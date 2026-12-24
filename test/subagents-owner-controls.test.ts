import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createHarnessSession, getExecutorCapabilities, HarnessRpcClient } from '@anyswarm/core';
import { createSubagentsController } from '../use-cases/subagents/harness/controller.js';
import { runProjectRpc } from '../src/harness/project-rpc.js';
import { subagentsAgentControls } from '../use-cases/subagents/project.js';

function executorBoundary() {
  const listeners = new Set<(event: any) => void>();
  const agents = new Map<string, any>([['root', { id: 'root', status: 'running' }]]);
  const inputs: any[] = [];
  const controls: string[] = [];
  const runtime: any = {
    id: 'owner-controls', state: 'ready',
    onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async list() { return [...agents.values()].map(agent => ({ ...agent })); },
    async get(id) { return { ...agents.get(id) }; },
    async spawn({ parentId }) {
      const agent = { id: 'member-' + agents.size, status: 'running', parentId };
      agents.set(agent.id, agent);
      return { ...agent };
    },
    async send(agentId, input, options) {
      inputs.push({ agentId, input, options });
      return { status: 'accepted', disposition: 'queued', inputId: 'input-' + inputs.length };
    },
    async interrupt(agentId, { requestId }) {
      controls.push('interrupt:' + agentId);
      agents.get(agentId).status = 'idle';
      return { status: 'interrupted', interruptId: requestId, discardedInputHashes: [] };
    },
    async stop(agentId) {
      controls.push('stop:' + agentId);
      agents.get(agentId).status = 'closed';
      return { agentId, execution: 'stopped', cleanup: 'complete', artifacts: [], errors: [], pending: [] };
    },
  };
  return { runtime, inputs, controls, agents, emit(event: unknown) { for (const listener of listeners) listener(event); } };
}

for (const executor of ['pi', 'codex'] as const) for (const transport of ['sdk', 'rpc'] as const) test(`owner controls reach a deep ${executor} member through ${transport}`, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-owner-controls-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const boundary = executorBoundary();
  const team = createSubagentsController(boundary.runtime, { maxDepth: 3 });
  team.attachRoot('root');
  const ready = Promise.withResolvers<void>();
  const end = Promise.withResolvers<void>();
  const ownerSession = createHarnessSession({ id: 'owner-test', apiVersion: 1, async run(context) {
    context.registerAgentControls({ runtime: boundary.runtime, ...subagentsAgentControls(team, getExecutorCapabilities(executor)) });
    context.markRunning();
    ready.resolve();
    await end.promise;
    return { outcome: 'completed', reason: 'done', artifacts: [], cleanup: { status: 'complete' } };
  } }, { outputRoot: join(directory, 'runs') });
  const input = new PassThrough();
  const output = new PassThrough();
  const rpc = transport === 'rpc' ? runProjectRpc(ownerSession, input, async record => { output.write(JSON.stringify(record) + '\n'); }, directory) : undefined;
  const session = transport === 'rpc' ? new HarnessRpcClient(Object.assign(new EventEmitter(), { stdin: input, stdout: output })) : ownerSession;
  const spawn = async (caller: string, name: string) => team.invoke({ caller: { runtimeId: boundary.runtime.id, agentId: caller },
    capability: { operation: 'spawn_agent' }, envelope: { operation_id: 'spawn-' + name },
    input: { task_name: name, message: 'work', fork_turns: 'none' }, signal: new AbortController().signal, assertAuthorized() {} } as any) as Promise<any>;
  try {
    await session.start({ cwd: directory, prompt: 'work' }, { requestId: 'start' });
    await ready.promise;
    const child = await spawn('root', 'child');
    const grandchild = await spawn(child.agentId, 'deep');
    const sibling = await spawn('root', 'sibling');
    const descriptor = await session.describe();
    assert.equal(descriptor.agents[grandchild.agentId].send?.supported, true);
    assert.equal(descriptor.agents[grandchild.agentId].interrupt?.supported, true);
    assert.equal(descriptor.agents[grandchild.agentId].stop?.supported, true);
    await session.agents.send(grandchild.agentId, 'change direction', { requestId: 'steer', mode: 'steer' });
    assert.ok(boundary.inputs.some(row => row.agentId === grandchild.agentId && row.input === 'change direction' && row.options.mode === 'steer'));
    const interrupted = await session.agents.interrupt(grandchild.agentId, { requestId: 'interrupt' });
    assert.deepEqual(await session.agents.interrupt(grandchild.agentId, { requestId: 'interrupt' }), interrupted);
    await assert.rejects(session.agents.interrupt(sibling.agentId, { requestId: 'interrupt' }), { code: 'REQUEST_ID_CONFLICT' });
    await team.drain();
    assert.equal(boundary.controls.filter(value => value === 'interrupt:' + grandchild.agentId).length, 1);
    assert.ok(boundary.inputs.some(row => row.agentId === child.agentId && row.input.includes('user-interrupt')));
    const stopped = await session.agents.stop(grandchild.agentId, { requestId: 'stop' });
    assert.deepEqual(await session.agents.stop(grandchild.agentId, { requestId: 'stop' }), stopped);
    assert.equal(boundary.controls.filter(value => value === 'stop:' + grandchild.agentId).length, 1);
    assert.equal(boundary.agents.get(sibling.agentId).status, 'running');
    await assert.rejects(session.agents.send(grandchild.agentId, 'restart', { requestId: 'restart' }), { code: 'SESSION_UNAVAILABLE' });
    assert.equal(team.readLiveState().memberCount, 4);
  } finally {
    end.resolve();
    await session.completion;
    await rpc;
    input.destroy();
    output.destroy();
    team.beginClose();
    team.dispose();
  }
});

test('uncertain member stop reconciles the original cleanup and sends one parent notice', async () => {
  const boundary = executorBoundary();
  const team = createSubagentsController(boundary.runtime, { maxDepth: 2 });
  team.attachRoot('root');
  const child = await team.invoke({ caller: { runtimeId: boundary.runtime.id, agentId: 'root' },
    capability: { operation: 'spawn_agent' }, envelope: { operation_id: 'spawn-child' },
    input: { task_name: 'child', message: 'work', fork_turns: 'none' }, signal: new AbortController().signal, assertAuthorized() {} } as any) as any;
  let stops = 0;
  boundary.runtime.stop = async agentId => {
    stops++;
    return { agentId, execution: stops === 1 ? 'unknown' : 'stopped', cleanup: stops === 1 ? 'pending' : 'complete', artifacts: [], errors: [] };
  };
  try {
    const first: any = await team.ownerControl('stop', child.agentId, 'original-stop');
    assert.equal(first.harnessEffects.status, 'unknown');
    await assert.rejects(team.sendMember(child.agentId, 'late followup', 'late', {}, new AbortController().signal), { code: 'SESSION_UNAVAILABLE' });
    const query = async () => { throw new Error('Stop reconciliation must use the original Runtime lifecycle'); };
    const [second, concurrent]: any[] = await Promise.all([
      team.reconcileOwnerControl('stop', child.agentId, 'original-stop', query),
      team.reconcileOwnerControl('stop', child.agentId, 'original-stop', query),
    ]);
    assert.deepEqual(concurrent, second);
    assert.equal(second.core.execution, 'stopped');
    assert.equal(stops, 2);
    await team.reconcileOwnerControl('stop', child.agentId, 'original-stop', query);
    await team.drain();
    assert.equal(stops, 2);
    assert.equal(boundary.inputs.filter(row => row.agentId === 'root' && row.input.includes('user-stop')).length, 1);
  } finally { team.beginClose(); team.dispose(); }
});

test('child interruption retains a discarded grandchild result whose native send receipt arrives late', async () => {
  const boundary = executorBoundary();
  const team = createSubagentsController(boundary.runtime, { maxDepth: 3 });
  team.attachRoot('root');
  const spawn = async (caller: string, name: string) => team.invoke({ caller: { runtimeId: boundary.runtime.id, agentId: caller },
    capability: { operation: 'spawn_agent' }, envelope: { operation_id: 'spawn-' + name },
    input: { task_name: name, message: 'work', fork_turns: 'none' }, signal: new AbortController().signal, assertAuthorized() {} } as any) as Promise<any>;
  const child = await spawn('root', 'child');
  const grandchild = await spawn(child.agentId, 'deep');
  const offered = Promise.withResolvers<string>();
  const released = Promise.withResolvers<void>();
  const send = boundary.runtime.send;
  boundary.runtime.send = async (agentId, input, options) => {
    if (agentId === child.agentId && input.includes('RETAIN_GRANDCHILD_RESULT')) { offered.resolve(input); await released.promise; }
    return send(agentId, input, options);
  };
  try {
    boundary.emit({ type: 'settled', agentId: grandchild.agentId, outcome: 'completed', output: 'RETAIN_GRANDCHILD_RESULT' });
    const queued = await offered.promise;
    boundary.runtime.interrupt = async (_agentId, { requestId }) => ({ status: 'interrupted', interruptId: requestId,
      discardedInputHashes: [createHash('sha256').update(queued).digest('hex')] });
    await team.ownerControl('interrupt', child.agentId, 'interrupt-child');
    released.resolve();
    await team.drain();
    await team.sendMember(child.agentId, 'resume', 'resume-child', {}, new AbortController().signal);
    const resumed = boundary.inputs.find(row => row.options.requestId === 'resume-child');
    assert.equal(JSON.parse(resumed.input).messages.filter(message => message.text === 'RETAIN_GRANDCHILD_RESULT').length, 1);
  } finally { released.resolve(); team.beginClose(); team.dispose(); }
});
