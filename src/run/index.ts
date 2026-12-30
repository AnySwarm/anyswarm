import { Journal } from '../core/recovery/journal.js';
import { recoverRun } from '../core/recovery/recover.js';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { policyPrograms } from '../contracts/policy.js';
import { openRecord } from '../analysis/index.js';
import type { Handle, Host, Plan, SafetyEnvelope, Json, Program, Report, RunRef } from '../contracts/sdk.js';
import { check, failure, fingerprint, identifier } from '../core/supervisor/commands.js';
import { Lane } from '../core/supervisor/capacity.js';
import { supervise } from '../core/supervisor/index.js';
import { Media } from '../media/index.js';
import { effectiveLimits, limitKeys } from '../contracts/limits.js';
import type { HostOptions } from './options.js';
export { readOnly } from '../analysis/recorder.js';
export type * from '../contracts/sdk.js';
export type * from './options.js';

function plan<I extends Json>(p: Program<I>, limits: SafetyEnvelope, options: HostOptions): Plan {
  const unsupported: string[] = limitKeys.filter(
    k =>
      !Number.isSafeInteger(limits[k]) ||
      limits[k] < (k === 'maxRedeliveries' || k === 'maxSubscriptions' ? 0 : 1) ||
      limits[k] > 2147483647,
  );
  for (const [name, profile] of Object.entries(options.profiles)) {
    const level = profile.requireReceipt;
    if (
      level !== undefined &&
      (!['session', 'client'].includes(level) ||
        [profile, ...Object.values(profile.workspaces ?? {})].some(
          p => 'executor' in p && p.executor.inputReceipt !== level && p.executor.inputReceipt !== 'client',
        ))
    )
      unsupported.push(name + ' input receipt');
  }
  const blocked = Boolean(options.durable && (p.controller || policyPrograms.has(p as Program<null>)));
  return {
    ok: !blocked && !unsupported.length && typeof p.setup === 'function',
    unsupported: blocked ? [...unsupported, 'controller'] : unsupported,
    effective: { ...effectiveLimits(limits, options), ...(options.durable ? { durable: true } : {}) },
    blindSpots: [
      'Profile and Medium capabilities checked during setup',
      'External effect verification',
      'Provider usage',
      'Process isolation',
    ],
  };
}

/** One host is one trusted deployment and operator namespace. Activation limits are per Run. */
export function createHost(config: HostOptions): Host {
  const options = {
    ...config,
    preparing: new Lane(config.maxPreparing ?? 8),
    // The same limit applies independently to stopping writers and reclaiming leases.
    stopping: new Lane(config.maxCleaning ?? 8),
    cleaning: new Lane(config.maxCleaning ?? 8),
  };
  for (const n of [options.cleanupMs, options.retention, options.reconcileMs, options.window]) {
    if (n !== undefined) check(Number.isSafeInteger(n) && n > 0 && n <= 2147483647, 'INVALID');
  }
  if (options.durable) {
    check(options.directory && options.version, 'INVALID');
    identifier(options.version);
  }
  const namespace = options.directory ? resolve(options.directory) : randomUUID();
  const runs = new Map<string, { hash: string; handle: Handle }>();
  if (options.directory) mkdirSync(options.directory, { recursive: true, mode: 0o700 });
  return {
    async plan(p, _input, limits) {
      return plan(p, limits, options);
    },
    async start(p, input, limits, req) {
      identifier(p.name);
      identifier(req.requestId);
      const id = fingerprint([namespace, 'run', req.requestId]);
      check(
        typeof p.setup === 'function' && (p.controller === undefined || typeof p.controller === 'function'),
        'INVALID',
      );
      const implementation = fingerprint([p.name, p.setup.toString(), p.controller?.toString() ?? null]);
      const version = options.version ?? implementation;
      const hash = fingerprint([p.name, version, implementation, input, limits]);
      const existing = runs.get(id);
      if (existing) {
        check(existing.hash === hash, 'CONFLICT');
        return existing.handle;
      }
      check(plan(p, limits, options).ok, 'INVALID');
      const directory = options.directory && join(namespace, id);
      if (directory) {
        try {
          mkdirSync(directory, { mode: 0o700 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw failure('CONFLICT');
          throw error;
        }
      }
      const run: RunRef = Object.freeze({ kind: 'run', run: id, id, generation: 1 });
      const effective = effectiveLimits(limits, options);
      const journal = options.durable ? Journal.acquire(directory!, run, options, effective) : undefined;
      let handle: Handle;
      try {
        handle = supervise(
          { ...options, version },
          { ...p },
          structuredClone(input),
          effective,
          run,
          directory,
          journal,
        );
      } catch (error) {
        journal?.close();
        throw error;
      }
      runs.set(id, { hash, handle });
      return handle;
    },
    async recover(ref, req) {
      identifier(req.requestId);
      check(options.durable && options.directory, 'UNSUPPORTED');
      check(ref.kind === 'run' && ref.id === ref.run && ref.generation === 1 && /^[a-f0-9]{64}$/.test(ref.id));
      const run = Object.freeze({ kind: 'run' as const, id: ref.id, run: ref.id, generation: 1 });
      const result = await recoverRun(options, join(namespace, ref.id), run);
      if (result.kind === 'resumed') runs.set(run.id, { hash: 'recovered', handle: result.handle });
      if (result.kind === 'terminal') runs.delete(run.id);
      return result;
    },
    async reopenForReview(ref) {
      check(ref.kind === 'run' && ref.id === ref.run && ref.generation === 1 && /^[a-f0-9]{64}$/.test(ref.id));
      const active = runs.get(ref.id)?.handle;
      if (active)
        return Object.freeze({
          run: active.run,
          lookup: active.lookup,
          reconcile: active.reconcile,
          exportRecord: active.exportRecord,
        });
      check(options.directory);
      const path = join(namespace, ref.id, 'media.sqlite');
      check(existsSync(path), 'UNAVAILABLE');
      const run = Object.freeze({ kind: 'run' as const, id: ref.id, run: ref.id, generation: 1 });
      const archive = join(namespace, ref.id, 'record.json');
      function readArchive() {
        // Recheck both artifacts on every access, including after a file replacement.
        const db = new Media({ path, runId: run.id, review: true });
        try {
          const bytes = new Uint8Array(readFileSync(archive));
          const reader = openRecord(bytes);
          const report = reader.report();
          check(report.runId === run.id, 'CONFLICT');
          const outcome = db.outcome();
          const terminal = db.terminalChange();
          if (outcome) check(outcome === report.outcome, 'CONFLICT');
          if (terminal) {
            const result = report.result;
            check(
              result && typeof result === 'object' && 'changeId' in result && result.changeId === terminal.changeId,
              'CONFLICT',
            );
          }
          return { bytes, reader, report };
        } finally {
          db.close();
        }
      }
      return {
        run,
        async lookup(key) {
          const db = new Media({
            path,
            runId: run.id,
            review: true,
            trackExternal: existsSync(join(namespace, run.id, 'checkpoints.sqlite')),
          });
          try {
            const status = db.lookup(key, 'requestId' in key ? 'host' : undefined);
            if (!status) throw failure('DENIED');
            return status;
          } finally {
            db.close();
          }
        },
        async exportRecord() {
          check(existsSync(archive), 'UNAVAILABLE');
          return readArchive().bytes;
        },
        async reconcile(): Promise<Report> {
          const summary = Journal.review(join(namespace, run.id), run);
          if (existsSync(archive)) {
            const { reader, report } = readArchive();
            const { verdict } = reader.verify();
            check(verdict !== 'violated', 'CONFLICT');
            if (summary) {
              check(summary.outcome === report.outcome, 'CONFLICT');
              if (verdict === 'inconclusive') summary.evidence = 'partial';
              return summary;
            }
            if (verdict === 'inconclusive') report.evidence = 'partial';
            return report;
          }
          const db = new Media({ path, runId: run.id, review: true });
          let terminal, outcome, unresolved;
          try {
            terminal = db.terminalChange();
            outcome = db.outcome();
            unresolved = db.unresolved();
          } finally {
            db.close();
          }
          if (summary) {
            check(!outcome || outcome === summary.outcome, 'CONFLICT');
            return { ...summary, evidence: 'partial' };
          }
          return {
            runId: run.id,
            outcome: outcome ?? 'failed',
            result: terminal ?? null,
            execution: 'unknown',
            resources: 'pending',
            artifacts: 'incomplete',
            evidence: 'partial',
            unresolved: ['interrupted host', ...unresolved],
            usage: { cost: null },
          };
        },
      };
    },
  };
}

export {
  startSwarm,
  planSwarm,
  type SwarmOptions,
  type SwarmHandle,
  type Duration,
  type SwarmPlan,
} from './swarm.js';
