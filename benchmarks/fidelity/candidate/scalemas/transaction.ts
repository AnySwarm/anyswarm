import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { createHost } from '@anyswarm/core/run';
import { localProvider, scriptExecutor, type ManagedDefinition } from '@anyswarm/core/adapters';
import type { Json, Status } from '@anyswarm/core/build';
import { bound, request } from '../../../../examples/swarm-program/expressiveness/common.js';
import { scaleMASTrial } from '../../../../examples/swarm-program/expressiveness/reference/scalemas/program.js';
import type { Publication } from '../../../../examples/swarm-program/expressiveness/reference/scalemas/store.js';

type Input = {
  members: { id: string; prompt: string }[];
  message: Publication;
  citing: Publication;
  invalid: Publication;
};

/** Exercise real SQLite rollback and request replay through the installed public
 * Host. The only fault is a retryable refusal after the handler has staged writes. */
export async function transactionCase(input: Input, work: string) {
  const actor = input.members[0].id;
  const trial = scaleMASTrial({
    members: [actor],
    resources: [],
    prompt: input.members[0].prompt,
    autoSteps: false,
  });
  const store = trial.store,
    original = trial.managed.knowledge;
  const snapshots: Record<string, unknown> = {};
  const events: { key: string; value: unknown }[] = [];
  const receipts: Status[] = [];
  let failure: string | undefined,
    failedOperation: string | undefined,
    fail = true;
  let staged: unknown;
  const managed: ManagedDefinition = {
    ...original,
    run(tx, action) {
      const value = original.run(tx, action);
      if (
        fail &&
        action.op === 'publish_message' &&
        (action.input as { references: string[] }).references.length
      ) {
        fail = false;
        staged = {
          transactionWeight: (tx.get('m0') as { weight: number }).weight,
          publishedWeight: store.messages[0].weight,
        };
        throw Object.assign(Error('controlled rollback after citation update'), { code: 'UNAVAILABLE' });
      }
      return value;
    },
  };
  const snapshot = (run: string, key: string) => {
    const db = new DatabaseSync(join(work, 'host', run, 'media.sqlite'), { readOnly: true });
    try {
      const rows = db.prepare('SELECT key, body FROM media_values').all() as { key: string; body: string }[];
      const persisted = Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.body)]));
      const count = Number(db.prepare('SELECT COUNT(*) AS n FROM media_receipts').get()!.n);
      snapshots[key] = {
        memory: {
          messages: structuredClone(store.messages),
          actions: structuredClone(store.actions),
          steps: store.groupStep,
          trace: structuredClone(store.trace),
        },
        persisted,
        receipts: count,
      };
      events.push({
        key,
        value: {
          messages: store.messages.length,
          weights: store.observe('weights'),
          actions: { ...store.actions },
          steps: store.groupStep,
          receipts: count,
        },
      });
    } finally {
      db.close();
    }
  };
  const executor = scriptExecutor(async (port) => {
    try {
      const medium = await bound(port, 'knowledge');
      const invoke = (value: Publication, id: string) =>
        port.invoke(medium, 'publish_message', value as unknown as Json, request(id));
      await invoke(input.message, 'initial');
      snapshot(port.self.run, 'before');
      try {
        await invoke(input.citing, 'citation');
        throw Error('Injected refusal did not run');
      } catch (error) {
        const e = error as { code?: string; operationId?: string };
        if (e.code !== 'UNAVAILABLE') throw error;
        failure = e.code;
        failedOperation = e.operationId;
      }
      const rejected = await port.lookup({ operationId: failedOperation! });
      snapshot(port.self.run, 'rolledBack');
      const retry = await invoke(input.citing, 'citation');
      receipts.push(await port.lookup({ operationId: retry.operationId }));
      snapshot(port.self.run, 'retried');
      const replay = await invoke(input.citing, 'citation');
      receipts.push(await port.lookup({ operationId: replay.operationId }));
      snapshot(port.self.run, 'replayed');
      const business = await invoke(input.invalid, 'business-rejection');
      receipts.push(await port.lookup({ operationId: business.operationId }));
      snapshot(port.self.run, 'rejected');
      events.push({
        key: 'recovery',
        value: {
          failure,
          state: rejected.state,
          effect: rejected.effect,
          sameOperation: failedOperation === retry.operationId,
          replayed: JSON.stringify(replay) === JSON.stringify(retry),
        },
      });
    } catch (error) {
      throw Object.assign(Error('ScaleMAS transaction probe failed'), { cause: error });
    }
  });
  const host = createHost({
    directory: join(work, 'host'),
    managed: { ...trial.managed, knowledge: managed },
    profiles: { peer: { provider: localProvider(), executor } },
  });
  const handle = await host.start(
    trial.program,
    null,
    { ...trial.limits, turnMs: 10000, deadlineMs: 15000 },
    request('rollback'),
  );
  try {
    const report = await handle.result();
    if (report.outcome !== 'completed' || report.execution !== 'stopped' || report.resources !== 'released')
      throw Error('Incomplete transactional probe');
    return {
      events,
      raw: { snapshots, staged, receipts, failedOperation, report },
      records: [Buffer.from(await handle.exportRecord()).toString('utf8')],
    };
  } finally {
    await handle.stop(request('rollback-cleanup'));
  }
}
