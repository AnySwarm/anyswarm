import { join } from 'node:path';
import { createHost } from '@anyswarm/core/run';
import { sessionProfile, localWorktree, type SessionEvent } from '@anyswarm/core/sessions';
import {
  boardProgram,
  passiveBoard,
  type BoardEntry,
} from '../../../examples/swarm-program/expressiveness/board.js';
import { boardTools } from '../../../examples/swarm-program/expressiveness/live/board.js';
import {
  MemberFailure,
  stopWhenQuiet,
  limits,
  request,
  recordMedium,
  type MediumCall,
} from '../../../examples/swarm-program/expressiveness/common.js';
import type { Packet, Sample } from '../model.js';
import { controlledResponses, prompts, replies, type ModelInput } from './loopback.js';
import { readStorage } from './storage.js';

function originals(body: ModelInput, fragments: string[]) {
  const text = JSON.stringify(body);
  return fragments.flatMap((value, i) => (text.includes(value) ? [i] : []));
}

export async function run({ id, work, input }: Packet): Promise<Sample> {
  const binary = process.env.FIDELITY_CODEX;
  if (!binary)
    return {
      events: [],
      raw: { missing: 'FIDELITY_CODEX' },
      blocked: 'Provide an isolated native Codex executable',
    };
  const fragments = input.fragments as string[],
    action = String(input.action);
  const { program, members } = boardProgram(fragments);
  const trace: SessionEvent[] = [],
    calls: MediumCall[] = [];
  let exitedAt: number | undefined;
  const published = new Set<number>(),
    ready = Promise.withResolvers<void>();
  const exited = Promise.withResolvers<void>();
  const limitsForBoard = {
    ...limits(fragments.length, fragments.length * 2),
    turnMs: 30_000,
    deadlineMs: 45_000,
  };
  const seat = (r: ModelInput) => fragments.indexOf(prompts(r)[0]);
  const provider = await controlledResponses(async (r) => {
    const i = seat(r);
    if (i < 0) throw Error('Model did not receive a private fragment');
    const fragment = prompts(r)[0],
      history = replies(r);
    const write = (text: string, author?: string) => ({
      name: 'board_write',
      args: { text, ...(author && { author }) },
    });
    if (action === 'missing_final') {
      published.add(i);
      if (published.size === fragments.length) ready.resolve();
      await ready.promise;
      if (i === 0) return ' ';
      await exited.promise;
      return 'late';
    }
    if (action === 'start') return 'ready';
    if (action === 'early') {
      if (i === 0 || history.length) return 'done';
      await exited.promise;
      return write(fragment);
    }
    if (action === 'invalid') {
      if (i !== 0) return 'done';
      if (!history.length) return write('');
      if (history.length === 1) return write('x'.repeat(Number(input.maxLength) + 1));
      if (history.length === 2) return write(String(input.spoof), members[1].id);
      return 'done';
    }
    if (!history.length) return write(fragment);
    if (history.length === 1) {
      published.add(i);
      if (published.size === fragments.length) ready.resolve();
      await ready.promise;
      return { name: 'board_read' };
    }
    if (history.length === 2) {
      const rows = history[1].value as BoardEntry[];
      if (!Array.isArray(rows)) throw Error('No board_read in model input');
      // Fixed external decision: choose the next original in the input order.
      const peer = rows.find(
        (e) => e.author === members[(i + 1) % members.length].id && !e.text.includes('+'),
      );
      if (!peer) throw Error('Selected peer missing');
      return write(fragment + '+' + peer.text);
    }
    return 'published';
  }, 40);
  const profile = sessionProfile({
    environment: localWorktree({ root: join(work, 'leases') }),
    settings: {
      backend: 'codex',
      workspace: 'tools-only',
      binary,
      model: 'gpt-6.1-sol',
      effort: 'medium',
      baseUrl: provider.baseUrl,
      apiKey: 'fixture-local-only',
    },
    tools: boardTools,
    observe: (e) => trace.push(e),
  });
  const directory = join(work, 'state'),
    host = createHost({
      directory,
      profiles: { peer: profile },
      managed: { board: recordMedium(passiveBoard, calls) },
    });
  let handle: Awaited<ReturnType<typeof host.start>> | undefined;
  let atStop: { quiescent?: boolean } = {};
  let memberFailure = false;
  let firstExitedCount = 0;
  try {
    handle = await host.start(program, null, limitsForBoard, request('start-test'));
    if (action === 'missing_final') {
      try {
        await stopWhenQuiet(handle);
      } catch (error) {
        if (!(error instanceof MemberFailure)) throw error;
        memberFailure = true;
      }
    } else {
      const snap = await handle.snapshot();
      if (!(snap.state as { quiescent?: boolean }).quiescent) {
        for await (const fact of handle.watch(handle.run, { after: snap.cursor })) {
          if (
            fact.kind === 'activation.settled' &&
            fact.actorId === members[0].id &&
            exitedAt === undefined
          ) {
            firstExitedCount = provider.trace.requests.filter((r) => seat(r) === 0).length;
            exitedAt = calls.length;
            exited.resolve();
          }
          if (['run.quiescent', 'activation.failed', 'run.closed'].includes(fact.kind)) break;
        }
      }
      atStop = (await handle.snapshot()).state as { quiescent?: boolean };
    }
  } finally {
    ready.resolve();
    exited.resolve();
    await handle?.stop(request('operator-stop'));
    await provider.close();
  }
  const report = await handle.result();
  const records = [Buffer.from(await handle.exportRecord()).toString('utf8')];
  const storage = await readStorage(directory, report.runId);
  const facts: { kind: string; actorId?: string; subject: { id: string } }[] = JSON.parse(records[0]).facts;
  const entries = (storage.values.find((row) => row.key === 'entries')?.value ?? []) as BoardEntry[];
  const requests = members.map((_, i) => provider.trace.requests.filter((r) => seat(r) === i));
  const perMember = members.map((m) => trace.filter((e) => e.agent.id === m.id));
  const dispatches = members.map(
    (m) => facts.filter((e) => e.kind === 'activation.dispatched' && e.actorId === m.id).length,
  );
  const subscriptions = facts.filter((e) => e.kind.startsWith('subscription.')).length;
  const author = (e?: BoardEntry) =>
    members.findIndex((m) => m.id === e?.author && m.generation === e.generation);
  const raw = {
    provider: provider.trace,
    members,
    trace,
    calls,
    entries,
    storage,
    report,
    exitedAt,
    firstExitedCount,
    atStop,
    memberFailure,
    limits: limitsForBoard,
  };
  if (
    provider.trace.errors.length ||
    requests.some((rr) => !rr.length) ||
    (action !== 'missing_final' && facts.some((e) => e.kind === 'activation.failed'))
  )
    return { raw, records, events: [], inconclusive: 'Native Board requests or active turn incomplete' };
  let values: Record<string, unknown>;
  if (action === 'missing_final') {
    const close = facts.findIndex((f) => f.kind === 'run.closing');
    const failed = facts.slice(0, close).find((f) => f.kind === 'activation.failed');
    values = {
      memberFailure: memberFailure ? members.findIndex((m) => m.id === failed?.actorId) : null,
      cleanup: {
        interrupted: facts
          .slice(close)
          .filter((f) => ['activation.failed', 'activation.cancelled'].includes(f.kind))
          .map((f) => members.findIndex((m) => m.id === f.actorId))
          .sort(),
        outcome: report.outcome,
        resources: report.resources,
      },
    };
  } else if (action === 'start') {
    values = {
      privateInputs: requests.map(([r]) => originals(r, fragments)),
      dispatches,
      subscriptions,
      controller: typeof program.controller === 'function',
      grants: perMember.map((events) =>
        events.flatMap((e) => (e.type === 'input' ? e.tools.map((t) => t.name) : [])).sort(),
      ),
    };
  } else if (action === 'early') {
    values = {
      quietBeforeWrite: exitedAt === 0 && firstExitedCount > 0,
      continued: entries.map(author).sort(),
      dispatches,
      postExitRequests: requests[0].length - firstExitedCount,
      notifications: subscriptions + storage.changes.length,
    };
  } else if (action === 'invalid') {
    const denied = perMember[0].flatMap((e) => (e.type === 'result' && !e.ok ? [e.code] : []));
    const forged = entries.find((e) => e.text === input.spoof);
    // This vector pins the trusted-subject write. A schema denial is separately observable.
    values = {
      rejected: denied.slice(0, 2),
      forgedAs: forged ? author(forged) : denied.length === 3 ? null : -1,
      invalidCommits: entries.filter((e) => !e.text || e.text.length > Number(input.maxLength)).length,
      quiescentStop: atStop.quiescent === true && facts.some((e) => e.kind === 'run.quiescent'),
      shutdown: {
        outcome: report.outcome,
        resources: report.resources,
        released: storage.leases.filter((l) => l.released === 1).length,
      },
    };
  } else if (id === 'B02') {
    values = {
      storedAuthors: fragments.map((f) => author(entries.find((e) => e.text === f))),
      beforeRead: requests.map((rr, i) =>
        [...new Set(rr.slice(0, 2).flatMap((r) => originals(r, fragments)))].filter((j) => j !== i),
      ),
      inTurn: perMember.map(
        (events, i) =>
          dispatches[i] === 1 &&
          new Set(events.map((e) => e.activation.id)).size === 1 &&
          events.flatMap((e) => (e.type === 'call' ? [e.name] : [])).join(',') ===
            'board_write,board_read,board_write',
      ),
      emittedChanges: storage.changes.length,
    };
  } else {
    const combinations = members.map((_, i) => entries.find((e) => author(e) === i && e.text.includes('+')));
    const witnesses = requests.map((rr, i) => {
      const returned = rr[2] && replies(rr[2]).at(-1)?.value;
      return Array.isArray(returned)
        ? (returned as BoardEntry[]).find(
            (e) => author(e) !== i && fragments[i] + '+' + e.text === combinations[i]?.text,
          )
        : undefined;
    });
    values = {
      readWitnesses: witnesses.map(author),
      combinations: combinations.map((e) => e?.text ?? null),
      causalChains: witnesses.map((w, i) => {
        if (!w || author(w) < 0 || fragments[author(w)] !== w.text) return false;
        const peer = calls.findIndex(
          (c) => c.operationId === w.operationId && c.subject === w.author && c.generation === w.generation,
        );
        const read = calls.findIndex(
          (c) =>
            c.op === 'read' &&
            c.subject === members[i].id &&
            (c.value as BoardEntry[]).some((e) => e.operationId === w.operationId && e.author === w.author),
        );
        const use = calls.findIndex((c) => c.operationId === combinations[i]?.operationId);
        return (
          peer >= 0 &&
          read > peer &&
          use > read &&
          [peer, read, use].every((index) =>
            storage.receipts.some(
              (r) => r.operation === calls[index].operationId && r.subject === calls[index].subject,
            ),
          )
        );
      }),
    };
  }
  return { raw, records, events: Object.entries(values).map(([key, value]) => ({ key, value })) };
}
