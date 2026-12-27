// anyswarm run ./claims.ts --record claims.json
import { defineSwarm, type AgentPort, type Json, type SafetyEnvelope } from '@anyswarm/core/build';
import { localProvider, scriptExecutor, type ManagedDefinition } from '@anyswarm/core/adapters';
import type { HostOptions } from '@anyswarm/core/run';

const id = (requestId: string) => ({ requestId });
type Ticket = { owner: string; epoch: number; standby?: string; result?: string; operationId?: string };
const write = { topic: 'tasks', effect: 'write' } as const;

// Application policy. First claimant wins. A second claimant becomes the standby.
// Core supplies subject, rechecks authority and commits state, change and receipt together.
const board: ManagedDefinition = {
  manifest: {
    claim: write, replace: write, submit: write, accept: write,
    notify: { topic: 'ready', effect: 'write' },
  },
  run(tx, { subject, op, input, operationId }) {
    // This signal only wakes a reviewer. All authoritative state lives on tasks.
    if (op === 'notify') return tx.append('ready', null);
    if (op === 'accept') {
      const draft = tx.get('draft') as Ticket | undefined;
      const index = tx.get('index') as Ticket | undefined;
      if (draft?.epoch !== 2 || draft.owner === subject || draft.result !== 'revised' ||
          index?.epoch !== 1 || index.owner !== subject || index.result !== 'indexed') throw Error('CONFLICT');
      tx.append('tasks', { draft, index });
      return { draft, index };
    }
    const { task, epoch, result } = input as { task: string; epoch?: number; result?: string };
    if (task !== 'draft' && task !== 'index') throw Error('INVALID');
    const current = tx.get(task) as Ticket | undefined;
    if (op === 'claim') {
      if (!current) {
        tx.put(task, { owner: subject, epoch: 1 });
        return 'owner';
      }
      if (current.owner === subject || current.standby || current.epoch !== 1 || current.result !== undefined)
        throw Error('CONFLICT');
      tx.put(task, { ...current, standby: subject });
      return 'standby';
    }
    if (!current || current.epoch !== epoch || current.result !== undefined) throw Error('CONFLICT');
    if (op === 'replace') {
      if (current.standby !== subject) throw Error('CONFLICT');
      tx.put(task, { owner: subject, epoch: epoch + 1 });
      return epoch + 1;
    }
    if (current.owner !== subject || typeof result !== 'string') throw Error('CONFLICT');
    tx.put(task, { ...current, result, operationId });
    return result;
  },
};

async function expectConflict(attempt: Promise<unknown>) {
  try {
    await attempt;
  } catch (error) {
    if ((error as { code?: string }).code === 'CONFLICT') return;
    throw error;
  }
  throw Error('An invalid write was accepted');
}

async function worker(port: AgentPort, reviewed: (value: Json) => void) {
  const [{ medium }] = await port.bindings();
  const submit = (epoch: number, key: string) =>
    port.invoke(medium, 'submit', { task: 'draft', epoch, result: 'obsolete' }, id(key));
  if (port.cause.kind === 'start') {
    const claim = await port.invoke(medium, 'claim', { task: 'draft' }, id('claim'));
    if (claim.value === 'owner') {
      await port.invoke(medium, 'claim', { task: 'index' }, id('other'));
      // Barrier. Return the permit while waiting, even at concurrency one. Reading
      // from the beginning also handles a replacement that already submitted.
      await port.wakeOnSelf({ source: { medium, topic: 'ready' }, after: 'beginning' }, id('watch'));
      return;
    }
    await expectConflict(submit(1, 'wrong-owner')); // Standby knows the epoch but has no write authority.
    // Force one handover for this exercise. A deployment chooses its own trigger.
    await port.invoke(medium, 'replace', { task: 'draft', epoch: 1 }, id('replace'));
    await expectConflict(submit(1, 'wrong-epoch')); // New owner, obsolete epoch.
    const receipt = await port.invoke(medium, 'submit', { task: 'draft', epoch: 2, result: 'revised' }, id('revised'));
    if (receipt.effect !== 'committed') throw Error('Unconfirmed draft');
    await expectConflict(submit(2, 'rewrite')); // Same owner and epoch, fresh request.
    await port.invoke(medium, 'notify', null, id('ready'));
    return;
  }
  if (port.cause.kind !== 'change') throw Error('Missing replacement');
  const { wake } = port.cause;
  const { proof } = await port.changes(wake, { limit: 1 });
  await expectConflict(submit(1, 'late'));
  await expectConflict(port.invoke(medium, 'accept', { result: 'forged' }, id('early')));

  // The original owner still has the other task. Replay the same request safely.
  const finishIndex = () => port.invoke(medium, 'submit', { task: 'index', epoch: 1, result: 'indexed' }, id('index'));
  const first = await finishIndex();
  const replay = await finishIndex();
  const receipt = await port.lookup({ operationId: first.operationId });
  if (first.operationId !== replay.operationId || receipt.effect !== 'committed' || !receipt.receiptRef)
    throw Error('Missing atomic receipt');

  await port.ack(wake.subscription, proof, id('ack'));
  const accepted = await port.invoke(medium, 'accept', null, id('accept'));
  reviewed(accepted.value);
}

export function deployment(reviewed: (value: Json) => void): HostOptions {
  return {
    managed: { board },
    profiles: { worker: { provider: localProvider(), executor: scriptExecutor(port => worker(port, reviewed)) } },
  };
}

export const options = deployment(() => {});
export const limits: SafetyEnvelope = {
  maxMembers: 2, maxConcurrent: 2, maxQueue: 2, maxActivations: 3,
  maxSubscriptions: 1, maxRedeliveries: 0, deadlineMs: 5000, turnMs: 2000,
};

export default defineSwarm<null>({
  name: 'claims',
  async setup(env) {
    const medium = await env.mount('board', {
      adapter: 'board', ownership: 'owned', config: {},
      requires: ['conditionalWrite', 'orderedChanges', 'atomicReceipt', 'commitFence'],
    }, id('board'));
    await env.finishOn({ medium, topic: 'tasks' }, id('finish'));
    for (const name of ['first', 'second']) {
      const agent = await env.spawn({ name, profile: 'worker' }, id(name));
      await env.bind(agent, medium, [
        { topic: 'tasks', ops: ['claim', 'replace', 'submit', 'accept'] },
        { topic: 'ready', ops: ['notify', 'read', 'subscribe'] },
      ], { requestId: 'rights-' + name, ifVersion: 0 });
      await env.activate(agent, null, id('start-' + name));
    }
  },
});
