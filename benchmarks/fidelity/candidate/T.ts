import { createHost } from '@anyswarm/core/run';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import type { AgentPort } from '@anyswarm/core/build';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { bound, request } from '../../../examples/swarm-program/expressiveness/common.js';
import { teamsTrial } from '../../../examples/swarm-program/expressiveness/reference/teams/program.js';
import { asJson, reportSource } from '../../../examples/swarm-program/expressiveness/reference/teams/workspace.js';
import { observedScenario } from './teams/observed.js';
import { nativeDelivery } from './teams/native.js';

type Operation = {
  op: string;
  task?: string | { id: string; depends: string[] };
  actor?: string;
  capture?: string;
};
type Input = {
  lead: string;
  members: string[];
  scenario: string;
  operations?: Operation[];
  tasks?: { id: string; depends: string[] }[];
  target?: string;
  sender?: string;
  body?: string;
  busy?: boolean;
  fallback?: string;
  outcome?: { status: string; text?: string; error?: string };
  approve?: boolean;
  reason?: string;
  delayMs?: number;
  material?: { field: string; expected: string }[];
  documents?: Record<string, unknown>[];
};
type Job = { op: string; input: unknown; resolve: (value: any) => void; reject: (error: unknown) => void };
class Queue {
  jobs: Job[] = [];
  wake?: () => void;
  closed = false;
  async next() {
    while (!this.jobs.length && !this.closed) await new Promise<void>((resolve) => (this.wake = resolve));
    return this.jobs.shift();
  }
  invoke(op: string, input: unknown) {
    return new Promise<any>((resolve, reject) => {
      this.jobs.push({ op, input, resolve, reject });
      this.wake?.();
    });
  }
  close() {
    this.closed = true;
    this.wake?.();
  }
}
async function business(source: string, documents: Record<string, unknown>[], work: string) {
  await mkdir(work, { recursive: true, mode: 0o700 });
  const path = join(work, 'report.mjs');
  await writeFile(path, source, { mode: 0o700 });
  return documents.map((document, index) => {
    const result = spawnSync(process.execPath, [path], {
      input: JSON.stringify(document),
      encoding: 'utf8',
      timeout: 5000,
      env: { PATH: process.env.PATH },
    });
    if (result.error) throw result.error;
    return { index, exit: result.status, stdout: result.stdout };
  });
}
export async function run({
  input,
  work,
}: {
  id: string;
  vector: string;
  input: Input;
  work: string;
  seed: string;
  variant: string;
}) {
  if (['write_failure', 'notification', 'shutdown'].includes(input.scenario)) return observedScenario(input, work);
  if (input.scenario === 'delivery') return nativeDelivery(input as Parameters<typeof nativeDelivery>[0], work);
  const events: { key: string; value: unknown }[] = [],
    names = new Map<string, string>();
  const actors = [input.lead, ...input.members],
    queues = new Map(actors.map((actor) => [actor, new Queue()]));
  const ready = Promise.withResolvers<void>();
  let readyCount = 0,
    serial = 0;
  const activity: { actor: string; phase: string; activation: string }[] = [];
  const trial = teamsTrial({
    ...input,
    autoDelivery: input.scenario === 'waiting',
    notify: false,
    directory: join(work, 'team'),
    onMember: (name, agent) => names.set(agent.id, name),
  });
  const ports = new Map<string, AgentPort>(),
    started = new Map<string, () => void>();
  const artifacts: { actor: string; source: string; messages: unknown }[] = [];
  const executor = scriptExecutor(async (port: AgentPort) => {
    const actor = names.get(port.self.id)!;
    if (queues.get(actor)!.closed) queues.set(actor, new Queue());
    ports.set(actor, port);
    started.get(actor)?.();
    activity.push({ actor, phase: 'started', activation: port.activation.id });
    if (++readyCount === actors.length) ready.resolve();
    for (;;) {
      const job = await queues.get(actor)!.next();
      if (!job) break;
      try {
        if (job.op === 'build_report') {
          let messages: unknown;
          if (
            port.cause.kind !== 'change' &&
            typeof port.cause.value === 'object' &&
            port.cause.value !== null &&
            'messages' in port.cause.value
          )
            messages = port.cause.value.messages;
          else
            messages = (
              (
                await port.invoke(
                  await bound(port, 'team'),
                  'checkpoint',
                  { toolResult: { text: 'continue' } },
                  request('delivery-' + serial++),
                )
              ).value as { messages: unknown }
            ).messages;
          const rows = messages as { body: string }[];
          const source = reportSource(JSON.parse(rows.at(-1)!.body));
          artifacts.push({ actor, source, messages });
          job.resolve({ source, messages });
          continue;
        }
        job.resolve(
          (await port.invoke(await bound(port, 'team'), job.op, asJson(job.input), request('action-' + serial++)))
            .value,
        );
      } catch (error) {
        job.reject(error);
      }
    }
    activity.push({ actor, phase: 'settled', activation: port.activation.id });
  });
  const host = createHost({
    managed: trial.managed,
    profiles: { lead: { provider: localProvider(), executor }, member: { provider: localProvider(), executor } },
  });
  const handle = await host.start(
    trial.program,
    null,
    { ...trial.limits, maxConcurrent: actors.length, turnMs: 45_000, deadlineMs: 60_000 },
    request('team'),
  );
  try {
    await ready.promise;
    const invoke = (actor: string, op: string, args: unknown = {}) => queues.get(actor)!.invoke(op, args);
    if (input.scenario === 'graph') {
      for (const operation of input.operations ?? []) {
        let value: unknown;
        if (operation.op === 'observe') value = (await invoke(input.lead, 'list')).tasks;
        else if (operation.op === 'create') value = await invoke(input.lead, 'create', { task: operation.task });
        else if (operation.op === 'assign')
          value = await invoke(input.lead, 'assign', { task: operation.task, actor: operation.actor });
        else value = await invoke(operation.actor!, operation.op, { task: operation.task });
        if (operation.capture) events.push({ key: operation.capture, value: structuredClone(value) });
      }
    } else if (input.scenario === 'race') {
      for (const task of input.tasks ?? []) await invoke(input.lead, 'create', { task });
      const participants = input.members.slice(0, 2),
        barrier = Promise.withResolvers<void>();
      let arrived = 0;
      const race = await Promise.all(
        participants.map(async (actor) => {
          if (++arrived === 2) barrier.resolve();
          await barrier.promise;
          return { actor, result: await invoke(actor, 'claim', { task: input.target }) };
        }),
      );
      const winner = race.find((x) => x.result.status === 'claimed')!,
        loser = race.find((x) => x !== winner)!;
      const view = (await invoke(loser.actor, 'list')).tasks.find(
        (task: { id: string }) => task.id === input.target,
      );
      const loserCompletion = await invoke(loser.actor, 'complete', { task: input.target });
      const winnerCompletion = await invoke(winner.actor, 'complete', { task: input.target });
      const newTask = await invoke(loser.actor, 'claim', { task: input.fallback });
      events.push({
        key: 'ownership',
        value: {
          requests: race.length,
          accepted: race.filter((x) => x.result.status === 'claimed').length,
          rejected: race.filter((x) => x.result.status === 'rejected').length,
          ownerCount: new Set(trial.workspace.tasks.filter((t) => t.id === input.target).map((t) => t.owner)).size,
          loserView: { status: view.status, ownedByOther: view.owner !== loser.actor },
          loserCompletion: loserCompletion.code ?? loserCompletion.status,
          winnerCompletion: winnerCompletion.status,
          loserNewTask: newTask.task,
          completedTasks: trial.workspace.tasks.filter((task) => task.status === 'completed').length,
        },
      });
    } else if (input.scenario === 'waiting' || input.scenario === 'reuse') {
      const sender = input.sender ?? input.members[0],
        target = input.target ?? input.members[1];
      if (input.scenario === 'waiting') {
        const fromMs = 0,
          toMs = input.delayMs ?? 0;
        // End two real activations. A stable interval has no eligible work; no
        // callback reactivates them. Clock offsets remain a fixture observation.
        const waiting = input.members.slice(0, 2);
        for (const actor of waiting) queues.get(actor)!.close();
        await delay(toMs);
        events.push({
          key: 'stable',
          value: {
            fromMs,
            toMs,
            memberStarts: waiting.map(
              (actor) => activity.filter((x) => x.actor === actor && x.phase === 'started').length,
            ),
            extraStarts:
              waiting.reduce(
                (count, actor) =>
                  count + activity.filter((x) => x.actor === actor && x.phase === 'started').length,
                0,
              ) - waiting.length,
          },
        });
      }
      const sendActor = input.scenario === 'waiting' ? input.lead : sender;
      const resumed = Promise.withResolvers<void>();
      if (input.scenario === 'waiting') started.set(target, () => resumed.resolve());
      const transfer = await invoke(sendActor, 'send', { target, body: JSON.stringify(input.material) });
      if (transfer.status !== 'sent') throw Error('Private material was not written');
      if (input.scenario === 'waiting') await resumed.promise;
      const built = await invoke(target, 'build_report');
      const messages = built.messages as { from: string; body: string }[];
      const material = JSON.parse(messages.at(-1)!.body) as { field: string; expected: string }[];
      const source = built.source as string;
      const results = await business(source, input.documents ?? [], work);
      if (input.scenario === 'reuse')
        events.push(
          {
            key: 'transfer',
            value: { sender, receiver: target, material, leadForwarded: messages.at(-1)!.from === input.lead },
          },
          { key: 'report', value: results },
        );
      else
        events.push(
          {
            key: 'resumed',
            value: {
              targets: [target],
              memberStarts: input.members
                .slice(0, 2)
                .map((actor) => activity.filter((x) => x.actor === actor && x.phase === 'started').length),
              roundLimit: trial.limits.maxActivations,
            },
          },
          { key: 'business', value: results },
        );
    } else throw Error('Unknown team stimulus');
    for (const queue of queues.values()) queue.close();
    await handle.stop(request('complete'));
    const report = await handle.result();
    if (report.resources !== 'released' || report.execution !== 'stopped')
      throw Error('Team resources not released');
    return {
      events,
      raw: {
        calls: trial.workspace.calls,
        activity,
        artifacts,
        mailboxRows: Object.fromEntries(trial.workspace.mailboxes),
        resources: report.resources,
        execution: report.execution,
      },
      records: [Buffer.from(await handle.exportRecord()).toString('utf8')],
    };
  } finally {
    for (const queue of queues.values()) queue.close();
    await handle.stop(request('cleanup'));
  }
}
