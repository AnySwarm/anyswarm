import { transactionCase } from './scalemas/transaction.js';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { Status } from '@anyswarm/core/build';
import { Queue } from './queue.js';
import {
  sealEvidence,
  verifyEvidence,
} from '../../../examples/swarm-program/expressiveness/reference/scalemas/evidence.js';
import { nativeHistoryProbe } from './scalemas/history.js';
import { nativeReadProbe } from './scalemas/native.js';
import { createHost } from '@anyswarm/core/run';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import type { AgentPort, Json } from '@anyswarm/core/build';
import { bound, request } from '../../../examples/swarm-program/expressiveness/common.js';
import { scaleMASTrial } from '../../../examples/swarm-program/expressiveness/reference/scalemas/program.js';
import {
  rankMessages,
  summarizeHistory,
  type Publication,
  type Resource,
} from '../../../examples/swarm-program/expressiveness/reference/scalemas/store.js';

type Input = {
  members: { id: string; prompt: string }[];
  resources: Resource[];
  experiment?: string;
  message?: Publication;
  query?: string;
  operations?: Array<Record<string, any>>;
  initialActions?: Record<string, number>;
  initialStep?: number;
};

/** Driver owns only clocks, barriers and fixture actions. Member operations always
 * traverse a live AgentPort and the public datastore tool surface. */
export async function run({
  input,
  vector,
  work,
}: {
  input: Input;
  id: string;
  vector: string;
  work: string;
  seed: string;
  variant: string;
}) {
  if (input.experiment === 'transaction-rollback')
    return transactionCase(input as unknown as Parameters<typeof transactionCase>[0], work);
  const events: { key: string; value: unknown }[] = [];
  const activity: { actor: string; event: string }[] = [];
  const receipts: { actor: string; op: string; operationId: string; value: unknown; receipt: Status }[] = [];
  const names = new Map<string, string>(),
    queues = new Map(input.members.map((member) => [member.id, new Queue()]));
  const ready = Promise.withResolvers<void>();
  let readyCount = 0;
  const trial = scaleMASTrial({
    members: input.members.map((member) => member.id),
    resources: input.resources,
    initialActions: input.initialActions,
    initialStep: input.initialStep,
    autoSteps: false,
    prompt: input.members[0].prompt,
    memberPrompts: Object.fromEntries(input.members.map((member) => [member.id, member.prompt])),
    onMember: (name, agent) => names.set(agent.id, name),
  });
  const executor = scriptExecutor(async (port: AgentPort) => {
    const actor = names.get(port.self.id)!;
    const medium = await bound(port, 'knowledge');
    activity.push({ actor, event: 'started' });
    if (++readyCount === input.members.length) ready.resolve();
    for (;;) {
      const job = await queues.get(actor)!.next();
      if (!job) break;
      try {
        const response = await port.invoke(
          medium,
          job.op,
          job.input,
          request('action-' + actor + '-' + trial.store.trace.length),
        );
        const receipt = await port.lookup({ operationId: response.operationId });
        receipts.push({
          actor,
          op: job.op,
          operationId: response.operationId,
          value: structuredClone(response.value),
          receipt,
        });
        job.resolve(response.value);
      } catch (error) {
        job.reject(error);
      }
    }
    activity.push({ actor, event: 'finished' });
  });
  const host = createHost({
    directory: join(work, 'host'),
    managed: trial.managed,
    profiles: { peer: { provider: localProvider(), executor } },
  });
  const handle = await host.start(
    trial.program,
    null,
    { ...trial.limits, turnMs: 60_000, deadlineMs: 90_000 },
    request('scalemas'),
  );
  try {
    await ready.promise;
    const invoke = (actor: string, op: string, args: unknown) => queues.get(actor)!.invoke(op, args as Json);
    if (input.experiment === 'overlap') {
      const actor = input.members[1].id;
      const publication = await invoke(actor, 'publish_message', input.message);
      activity.push({ actor, event: 'published' });
      const search = await invoke(actor, 'search_datastore', { query: input.query });
      activity.push({ actor, event: 'search_returned' });
      events.push({
        key: 'profile',
        value: input.members.map((member) => ({
          actor: member.id,
          prompt: member.prompt,
          tools: ['publish_message', 'search_datastore', 'visit_messages'],
        })),
      });
      for (const queue of queues.values()) queue.close();
      await handle.result();
      events.push(
        {
          key: 'activity',
          value: activity.filter(
            (event) => !['started', 'finished'].includes(event.event) || event.actor === input.members[0].id,
          ),
        },
        { key: 'results', value: { publication, search } },
      );
    } else {
      for (const operation of input.operations ?? []) {
        let value: unknown;
        if (operation.op === 'observe')
          value =
            operation.subject === 'commits'
              ? {
                  replies: receipts.length,
                  receipts: receipts.filter(
                    (r) => r.receipt.state === 'confirmed' && r.receipt.effect === 'committed',
                  ).length,
                  publications: trial.store.messages.length,
                }
              : trial.store.observe(operation.subject);
        else if (operation.op === 'wall') continue;
        else if (operation.op === 'step') {
          trial.store.step();
          continue;
        } else if (operation.op === 'leave') {
          value = trial.store.leave(operation.actor);
          queues.get(operation.actor)!.close();
        } else if (operation.op === 'rank')
          value = rankMessages(operation.relevance, operation.weights, operation.addresses).map(
            (hit) => hit.address,
          );
        else if (operation.op === 'summarize')
          value = summarizeHistory(operation.history, operation.modelSummary, operation.previousSummary);
        else if (operation.op === 'final') value = trial.store.final(operation.answer);
        else if (operation.op === 'concurrent_publish') {
          const replies = (await Promise.all(
            operation.messages.map((message: { actor: string; input: Publication }) =>
              invoke(message.actor, 'publish_message', message.input),
            ),
          )) as { status: string; address?: string }[];
          const addresses = replies.filter((reply) => reply.status === 'ok').map((reply) => reply.address!);
          value = {
            addresses,
            artifacts: addresses.map(
              (address) => trial.store.messages.find((message) => message.address === address)!.artifact,
            ),
            accepted: addresses.length,
          };
        } else value = await invoke(operation.actor, operation.op, operation.input);
        if (operation.capture) events.push({ key: operation.capture, value: structuredClone(value) });
      }
      for (const queue of queues.values()) queue.close();
      await handle.result();
    }
    const report = await handle.result();
    if (report.resources !== 'released' || report.execution !== 'stopped')
      throw Error('ScaleMAS resources not released');
    const database = new DatabaseSync(join(work, 'host', report.runId, 'media.sqlite'), { readOnly: true });
    let storage: {
      messages: unknown[];
      metadata: unknown;
      actions: Record<string, unknown>;
      receipts: number;
      maxRecordBytes: number;
    };
    try {
      const rows = database.prepare('SELECT key, body FROM media_values').all() as {
        key: string;
        body: string;
      }[];
      storage = {
        messages: rows
          .filter((r) => /^m\d+$/.test(r.key))
          .sort((a, b) => Number(a.key.slice(1)) - Number(b.key.slice(1)))
          .map((r) => JSON.parse(r.body)),
        metadata: JSON.parse(rows.find((r) => r.key === 'metadata')?.body ?? 'null'),
        actions: Object.fromEntries(
          rows.filter((r) => r.key.startsWith('actions-')).map((r) => [r.key.slice(8), JSON.parse(r.body)]),
        ),
        receipts: Number(database.prepare('SELECT COUNT(*) AS n FROM media_receipts').get()!.n),
        maxRecordBytes: Math.max(0, ...rows.map((r) => Buffer.byteLength(r.body))),
      };
    } finally {
      database.close();
    }
    const final = input.operations?.find((operation) => operation.op === 'final')?.answer as
      | Publication
      | undefined;
    let evidenceIntegrity: unknown;
    if (final) {
      const seal = sealEvidence(final.references, trial.store.messages, trial.store.resources);
      const changed = new Map(trial.store.resources);
      const source = seal.nodes.find((node) => node.kind === 'resource')?.address;
      if (source) changed.set(source, changed.get(source)! + '\nControlled altered version.');
      evidenceIntegrity = {
        seal,
        intact: verifyEvidence(seal, trial.store.messages, trial.store.resources),
        changedResource: verifyEvidence(seal, trial.store.messages, changed),
        missingPredecessor: verifyEvidence(seal, trial.store.messages.slice(1), trial.store.resources),
      };
    }
    const native = input.operations?.some((operation) => operation.capture === 'nine')
      ? await nativeReadProbe(trial.store, work)
      : undefined;
    const history = vector === 'history_rewrite' ? await nativeHistoryProbe(work) : undefined;
    const result = {
      events,
      raw: {
        calls: trial.store.trace,
        receipts,
        storage,
        activity,
        resources: report.resources,
        execution: report.execution,
        ...(evidenceIntegrity ? { evidenceIntegrity } : {}),
        ...(history?.raw ? { history: history.raw } : {}),
        ...(native?.raw ? { native: native.raw } : {}),
      },
      records: [
        Buffer.from(await handle.exportRecord()).toString('utf8'),
        ...(history?.record ? [history.record] : []),
        ...(native?.record ? [native.record] : []),
      ],
    };
    const blocked = native?.blocked ?? history?.blocked;
    return blocked ? { ...result, blocked } : result;
  } finally {
    for (const queue of queues.values()) queue.close();
    await handle.stop(request('cleanup'));
  }
}
