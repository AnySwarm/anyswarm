import type { Deployment } from '../supervisor/capacity.js';
import { readFileSync } from 'node:fs';
import { openRecord } from '../../analysis/index.js';
import { join } from 'node:path';
import type { AttachedMedium, Lease } from '../../contracts/ports.js';
import type { RecoveryResult, Report, RunRef } from '../../contracts/sdk.js';
import { Media } from '../../media/index.js';
import type { HostOptions } from '../../run/options.js';
import { check, fingerprint } from '../supervisor/commands.js';
import { supervise } from '../supervisor/index.js';
import { Journal, localOnly, type Allocation } from './journal.js';

async function within<T>(end: number, task: () => Promise<T>): Promise<T | undefined> {
  const ms = end - Date.now();
  if (ms <= 0) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      task(),
      new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), ms);
      }),
    ]);
    if (Date.now() < end) return result;
  } catch {
    return;
  } finally {
    clearTimeout(timer);
  }
}

async function verifyWriter(row: Allocation, options: HostOptions, end: number, terminal: boolean) {
  if (row.released) return terminal;
  const { ref, spec, operationId } = row;
  if (!Object.hasOwn(options.profiles, spec.profile)) return false;
  const profile = options.profiles[spec.profile];
  if (row.local !== localOnly(profile) || profile.artifacts || profile.executor.nonRecoverable) return false;
  if (row.local) {
    if (terminal) row.released = true;
    return true;
  }
  const provider = profile.provider;
  if (!provider.stopWriters || !row.deployment || provider.deployment !== row.deployment) return false;
  const matches = await within(end, () => provider.find(ref, { requestId: operationId }));
  if (!matches || matches === 'unknown' || matches.length > 1) return false;
  if (!matches.length) {
    if (!terminal) return false;
    // Provider.find is authoritative for this exact allocation identity.
    row.released = true;
    return true;
  }
  const lease: Lease = matches[0];
  if (
    lease.deployment !== row.deployment ||
    lease.generation !== ref.generation ||
    (row.lease && fingerprint(row.lease) !== fingerprint(lease))
  )
    return false;
  if ((await within(end, () => provider.stopWriters!(ref, lease))) !== 'stopped') return false;
  if (terminal) {
    row.released =
      (await within(end, () => provider.release(lease, { requestId: 'release-' + operationId }))) === 'released';
    return row.released;
  }
  return !!row.lease;
}

async function reconcileEffects(media: Media, options: HostOptions, end: number) {
  const connections: string[] = [];
  for (const { adapter, operationId } of media.pendingEffects()) {
    if (Date.now() >= end) break;
    if (!options.attached || !Object.hasOwn(options.attached, adapter)) continue;
    let endpoint: AttachedMedium | undefined;
    let timedOut = false;
    try {
      endpoint = options.attached[adapter]();
      if (!endpoint.resolve) continue;
      // The timer can win just before Date.now() reaches the next millisecond.
      // Stop this pass on timeout instead of opening another connection.
      const reply = await within(end, async () => {
        try {
          return { status: await endpoint!.resolve!(operationId) };
        } catch {
          return { status: undefined };
        }
      });
      timedOut = !reply;
      if (reply?.status) media.resolveEffect(operationId, reply.status);
    } catch {
      /* An unavailable endpoint cannot disprove a write. */
    } finally {
      if (endpoint) {
        // Issue disconnect even when the lookup exhausted the cleanup budget.
        const closed = Promise.resolve()
          .then(() => endpoint!.disconnect())
          .then(
            () => true,
            () => false,
          );
        if (timedOut || !(await within(end, () => closed))) connections.push('disconnect-' + operationId);
      }
    }
    if (timedOut) break;
  }
  return { effects: media.pendingEffects().map(x => x.operationId), connections };
}

function complete(directory: string, report?: Report) {
  if (report?.evidence !== 'complete') return false;
  try {
    const archive = openRecord(readFileSync(join(directory, 'record.json')));
    const prior = archive.report();
    return (
      prior.runId === report.runId && prior.outcome === report.outcome && archive.verify().verdict === 'consistent'
    );
  } catch {
    return false;
  }
}

export async function recoverRun(options: Deployment, directory: string, run: RunRef): Promise<RecoveryResult> {
  const journal = Journal.acquire(directory, run, options);
  const image = journal.image;
  let media: Media | undefined;
  let resumed = false;
  try {
    media = new Media({ path: join(directory, 'media.sqlite'), runId: run.id, trackExternal: true, existing: true });
    const marker = media.terminalChange();
    // An open-phase terminal change and the decision share the Medium commit.
    // SIGKILL may occur before the separate ownership checkpoint is refreshed.
    const prior = media.outcome();
    if (prior) {
      check(!image.decision || image.decision.outcome === prior, 'CONFLICT');
      image.decision ??= { outcome: prior, result: null };
    }
    if (marker) {
      check(!image.decision || image.decision.outcome === 'completed', 'CONFLICT');
      image.decision = { outcome: 'completed', result: marker };
    }
    if (!image.decision && !image.schedule)
      image.decision = { outcome: 'failed', result: { reason: 'interrupted setup' } };
    if (!image.decision && Date.now() >= image.deadlineAt)
      image.decision = { outcome: 'expired', result: { reason: 'deadlineMs' } };
    if (image.decision && !prior) media.decide(image.decision.outcome);
    journal.persist();
    const end = Date.now() + (options.cleanupMs ?? 2000);
    const pending: string[] = [];
    for (const row of image.members) {
      if (!(await verifyWriter(row, options, end, !!image.decision))) pending.push(row.ref.id);
      else if (row.released) {
        media.recoveredRelease(row.ref, row.operationId, row.lease);
        journal.persist();
      }
    }
    const { effects, connections } = await reconcileEffects(media, options, end);
    media.close();
    media = undefined;
    if (image.decision) {
      // Preserve the original business decision. Cold cleanup changes physical
      // state only. Missing shutdown evidence is never synthesized as complete.
      const report: Report = {
        runId: run.id,
        ...image.decision,
        execution: pending.length ? 'unknown' : 'stopped',
        resources: pending.length || connections.length ? 'pending' : 'released',
        artifacts: 'na',
        evidence:
          complete(directory, image.report) && !effects.length && !pending.length && !connections.length
            ? 'complete'
            : 'partial',
        unresolved: [...pending, ...connections, ...effects],
        usage: image.report?.usage ?? { activations: image.schedule?.dispatched ?? 0, cost: null },
      };
      image.report = report;
      journal.persist();
      return { kind: 'terminal', report };
    }
    if (pending.length || effects.length || connections.length)
      return { kind: 'pending', unresolved: [...pending, ...connections, ...effects] };
    // Check the absolute deadline again after probing external systems.
    if (Date.now() >= image.deadlineAt) {
      image.decision = { outcome: 'expired', result: { reason: 'deadlineMs' } };
      journal.persist();
      return { kind: 'pending', unresolved: ['deadline cleanup'] };
    }
    for (const { spec } of image.mounts) {
      const available = spec.ownership === 'attached' ? options.attached : options.managed;
      if (spec.ownership === 'owned' && spec.adapter === 'm1.stream') continue;
      check(available && Object.hasOwn(available, spec.adapter), 'UNSUPPORTED');
    }
    image.epoch++;
    journal.persist();
    const handle = supervise(options, undefined, null, image.limits, run, directory, journal);
    resumed = true;
    return { kind: 'resumed', handle, epoch: image.epoch };
  } finally {
    media?.close();
    if (!resumed) journal.close();
  }
}
