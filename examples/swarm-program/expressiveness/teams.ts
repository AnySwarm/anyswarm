import { setTimeout } from 'node:timers/promises';
import { defineSwarm, type Agent, type AgentPort, type Json } from '@anyswarm/core/build';
import { localProvider, scriptExecutor, type ManagedDefinition } from '@anyswarm/core/adapters';
import { createHost } from '@anyswarm/core/run';
import { bound, conflict, initial, inspect, invalid, limits, object, recordMedium, request,
  requireThat, text, type MediumCall } from './common.js';

export type TeamTask = { id: string; dependencies: string[]; creator: string; owner?: string; result?: Json };
export type TeamMessage = { from: string; to: string; body: Json; operationId: string };
export type TeamState = { tasks: TeamTask[]; members: string[] };
const route = (effect: 'read' | 'write') => ({ topic: 'state', effect });

/** Application task and mailbox rules. Core has no built-in meaning for claim. */
export const teamMedium: ManagedDefinition = {
  manifest: {
    join: route('write'), create: route('write'), claim: route('write'), complete: route('write'),
    send: route('write'), inbox: route('read'), list: route('read'),
  },
  run(tx, { subject, op, input, operationId }) {
    const tasks = (tx.get('tasks') ?? []) as TeamTask[];
    const members = (tx.get('members') ?? []) as string[];
    const messages = (tx.get('messages') ?? []) as TeamMessage[];
    if (op === 'list') return { tasks, members };
    if (op === 'inbox') return messages.filter(m => m.to === subject);
    if (op === 'join') {
      if (members.includes(subject)) return subject;
      if (members.length >= 32) return invalid('FULL');
      tx.put('members', [...members, subject]);
      return subject;
    }
    const data = object(input);
    if (op === 'send') {
      const to = text(data.to, 128);
      if (!members.includes(to) || !members.includes(subject) || to === subject || data.body === undefined)
        return invalid('DENIED');
      const message = { from: subject, to, body: data.body, operationId };
      tx.put('messages', [...messages, message]);
      return message;
    }
    const id = text(data.id, 64);
    const task = tasks.find(t => t.id === id);
    if (op === 'create') {
      if (task) return invalid('CONFLICT');
      if (!Array.isArray(data.dependencies) || data.dependencies.length > 16 || tasks.length >= 32)
        return invalid('INVALID');
      const dependencies = data.dependencies.map(d => text(d, 64));
      if (new Set(dependencies).size !== dependencies.length || dependencies.some(d => !tasks.some(t => t.id === d)))
        return invalid('INVALID');
      const created: TeamTask = { id, dependencies, creator: subject };
      tx.put('tasks', [...tasks, created]);
      return created;
    }
    if (!task) return invalid('INVALID');
    if (op === 'claim') {
      if (task.owner || task.dependencies.some(d => tasks.find(t => t.id === d)?.result === undefined))
        return invalid('CONFLICT');
      task.owner = subject;
    } else {
      if (task.owner !== subject || task.result !== undefined || data.result === undefined) return invalid('CONFLICT');
      task.result = data.result;
    }
    tx.put('tasks', tasks);
    return task;
  },
};

export const teamMemberOps = ['join', 'list', 'claim', 'complete', 'send', 'inbox'] as const;
export const teamLeadOps = [...teamMemberOps, 'create'] as const;

export function verifyTeams(calls: readonly MediumCall[]) {
  const sent = calls.find(c => c.op === 'send');
  requireThat(sent, 'Missing direct message');
  const msg = sent.value as TeamMessage;
  const read = calls.findIndex(c => c.op === 'inbox' && c.subject === msg.to &&
    (c.value as TeamMessage[]).some(m => m.operationId === msg.operationId));
  requireThat(read >= 0, 'Missing direct message read');
  const completion = calls.findIndex((c, i) => i > read && c.subject === msg.to && c.op === 'complete' &&
    object(c.input).id === 'right' && object(c.input).result === 25);
  requireThat(completion >= 0 && sent.subject !== msg.to && msg.body === 7, 'Missing peer result adoption');
  const summary = calls.findIndex(c => c.op === 'claim' && object(c.input).id === 'summary');
  requireThat(summary > completion, 'Summary preceded dependencies');
  requireThat(calls.some((c, i) => i > summary && c.op === 'complete' && object(c.input).id === 'summary' &&
    object(c.input).result === 25), 'Missing final summary');
}

export async function runTeams(maxConcurrent = 2) {
  requireThat(maxConcurrent >= 2, 'Polling teammates require two execution slots');
  const calls: MediumCall[] = [];
  let conflicts = 0;
  let value = 0;
  let leadRef: Agent;
  const claimed = Promise.withResolvers<void>();
  const joined = Promise.withResolvers<void>();
  let joinCount = 0;
  const host = createHost({ managed: { team: recordMedium(teamMedium, calls) }, profiles: {
    lead: { provider: localProvider(), executor: scriptExecutor(async port => {
      const medium = await bound(port, 'team');
      if (port.cause.kind === 'input') {
        const state = (await port.invoke(medium, 'list', {}, request('summary-input'))).value as TeamState;
        const right = state.tasks.find(t => t.id === 'right');
        requireThat(right?.result === 25, 'Missing direct result');
        await port.invoke(medium, 'claim', { id: 'summary' }, request('claim-summary'));
        await port.invoke(medium, 'complete', { id: 'summary', result: right.result }, request('publish-summary'));
        return;
      }
      await port.invoke(medium, 'join', {}, request('join'));
      for (const [id, dependencies] of [['left', []], ['right', []], ['summary', ['left', 'right']]] as const)
        await port.invoke(medium, 'create', { id, dependencies: [...dependencies] }, request('create-' + id));
      const children = [];
      for (let i = 0; i < 2; i++) {
        const child = await port.spawn('team', request('recruit-' + i));
        children.push(child);
        await port.bind(child, 'team', 'member', initial('bind-' + i));
      }
      for (const [i, child] of children.entries()) await port.startChild(child, 'team', request('start-' + i));
    }) },
    member: { provider: localProvider(), delegable: true, executor: scriptExecutor(async (port: AgentPort) => {
      const medium = await bound(port, 'team');
      const call = (op: string, data: Json, key = op) => port.invoke(medium, op, data, request(key));
      await call('join', {});
      if (++joinCount === 2) joined.resolve();
      await joined.promise;
      let task: 'left' | 'right';
      try {
        await call('claim', { id: 'left' }, 'claim-left');
        task = 'left';
      } catch (error) {
        if ((error as { code?: string }).code !== 'CONFLICT') throw error;
        conflicts++;
        task = 'right';
        await call('claim', { id: task }, 'claim-right');
      }
      if (task === 'right') {
        await conflict(call('claim', { id: 'summary' }, 'early-summary')); conflicts++;
        await conflict(call('complete', { id: 'left', result: 'forged' }, 'wrong-owner')); conflicts++;
        claimed.resolve();
        for (let attempt = 0; attempt < 100; attempt++) {
          const inbox = await call('inbox', {}, 'inbox-' + attempt);
          const message = (inbox.value as TeamMessage[])[0];
          if (message) {
            value = Number(message.body) + 18;
            await call('complete', { id: task, result: value });
            return;
          }
          await setTimeout(1);
        }
        throw Error('Message was not delivered');
      }
      await claimed.promise;
      const state = (await call('list', {})).value as TeamState;
      const peer = state.tasks.find(t => t.id === 'right')?.owner;
      requireThat(peer && peer !== port.self.id, 'Missing teammate');
      await call('send', { to: peer, body: 7 });
      await call('complete', { id: task, result: 7 });
    }) },
  } });
  const program = defineSwarm<null>({
    name: 'agent-teams',
    async setup(s) {
      const team = await s.mount('team', { adapter: 'team', ownership: 'owned', config: {} }, request('team'));
      const lead = await s.spawn({ name: 'lead', profile: 'lead' }, request('lead'));
      leadRef = lead;
      await s.bind(lead, team, [{ topic: 'state', ops: teamLeadOps }], initial('lead-rights'));
      await s.delegate({ name: 'team', issuer: lead, profile: 'member', maxChildren: 2, allowInitialStart: true,
        childGrants: [{ name: 'member', medium: team, grants: [{ topic: 'state', ops: teamMemberOps }] }],
      }, request('delegate'));
      await s.activate(lead, 'Build a team', request('start'));
    },
    async controller(c) {
      const { cursor } = await c.snapshot();
      let settled = 0;
      for await (const fact of c.watch(c.run, { after: cursor, signal: c.signal })) {
        if (fact.kind === 'activation.failed') throw Error('Team failed');
        if (fact.kind !== 'activation.settled') continue;
        settled++;
        if (settled === 3) await c.activate(leadRef, 'summarize', request('summary-turn'));
        if (settled === 4) return c.finish({ result: value }, request('done'));
      }
    },
  });
  const handle = await host.start(program, null, { ...limits(3, 4), maxConcurrent }, request('teams-run'));
  const result = await inspect(handle);
  verifyTeams(calls);
  const right = calls.findLast(c => c.op === 'complete' && object(c.input).id === 'right');
  requireThat(right && value === 25, 'Incorrect result');
  return { ...result, calls, conflicts, value };
}
