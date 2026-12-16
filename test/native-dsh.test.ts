import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const { swarmTools } = await import(pathToFileURL(resolve('plugins/dsh/tools.js')).href);

function harness() {
  const root = { id: 'root' };
  const controller = new AbortController();
  const exec = { agent: root, signal: controller.signal };
  const requests = [];
  const stopped = [];
  const peers = [];
  const host = {
    rootOf: agent => agent.parent ?? agent,
    getProvider: name => name === 'spawn' && { continuable: true, inheritsParentContext: false },
    capacityOf: () => ({ running: 0, limit: 4 }),
    resolveMaxDepth: () => 1,
    async startActivation(request) {
      requests.push(request);
      const name = 'agent-' + requests.length;
      const result = Promise.withResolvers();
      peers.push(result);
      return { name, result: result.promise, async dispose() { stopped.push(name); result.resolve(); } };
    },
  };
  const tools = Object.fromEntries(swarmTools(host).map(tool => [tool.name, tool.execute]));
  return { ...tools, controller, exec, host, requests, stopped, peers };
}

test('DSH bundle launches fresh local peers without overriding the root model or cwd', async () => {
  const manifest = JSON.parse(await readFile('plugins/dsh/package.json', 'utf8'));
  const patch = await readFile(resolve('plugins/dsh', manifest.dsh.bundle.patch), 'utf8');
  assert.ok(patch.includes(manifest.name));
  const { swarm_start, swarm_stop, exec, requests, peers, stopped } = harness();
  const names = await swarm_start({ goal: 'Fix the parser' }, exec);
  assert.deepEqual(names, ['agent-1', 'agent-2']);
  for (const request of requests) {
    assert.equal(request.parent, exec.agent);
    assert.equal(request.signal, exec.signal);
    assert.equal(request.provider, 'spawn');
    assert.equal(request.delivery, 'parent');
    assert.equal(request.maxDepth, 1);
    assert.equal(request.agentOptions, undefined);
    assert.equal(request.cwd, undefined);
    assert.match(request.prompt[0].text, /shared directory.*Fix the parser/s);
  }
  await assert.rejects(swarm_stop({ name: names[0] }, { ...exec, agent: { id: 'other' } }), /No live/);
  await swarm_stop({ name: names[0] }, exec);
  peers[1].resolve();
  await Promise.resolve();
  await assert.rejects(swarm_stop({ name: names[1] }, exec), /No live/);
  assert.deepEqual(stopped, ['agent-1']);
});

test('DSH rejects recursive, unsupported, over-capacity or cancelled requests before launch', async () => {
  const { swarm_start, exec, requests, controller } = harness();
  const goal = 'Find a repro';
  for (const options of [{ count: 0 }, { count: 1.2 }, { count: 5 }, { workspace: 'worktree' }, { goal: ' ' }]) {
    await assert.rejects(swarm_start({ goal, ...options }, exec));
  }
  await assert.rejects(swarm_start({ goal }, { ...exec, agent: { parent: exec.agent } }), /root/);
  controller.abort();
  await assert.rejects(swarm_start({ goal }, exec), { name: 'AbortError' });
  assert.equal(requests.length, 0);
});

test('DSH releases earlier activations when a later admission fails', async () => {
  const { swarm_start, exec, host, requests, stopped } = harness();
  const start = host.startActivation;
  host.startActivation = async request => {
    if (requests.length) throw new Error('capacity changed');
    return start(request);
  };
  await assert.rejects(swarm_start({ goal: 'Reproduce' }, exec), /capacity changed/);
  assert.deepEqual(stopped, ['agent-1']);
});

test('DSH refuses a disabled depth policy or a provider that would fork private history', async () => {
  const { swarm_start, exec, host, requests } = harness();
  host.resolveMaxDepth = () => 0;
  await assert.rejects(swarm_start({ goal: 'Check tests' }, exec), /disabled/);
  host.resolveMaxDepth = () => 1;
  host.getProvider = () => ({ continuable: true, inheritsParentContext: true });
  await assert.rejects(swarm_start({ goal: 'Check tests' }, exec), /fresh sessions/);
  assert.equal(requests.length, 0);
});

test('DSH 0.2 uses its local spawn provider and enforces capacity on each admission', async () => {
  const { host, swarm_start, exec, requests, stopped } = harness();
  host.getProvider = () => ({ prepareContinuable() {}, inheritsParentContext: false });
  delete host.capacityOf;
  const start = host.startActivation;
  host.startActivation = async request => {
    if (requests.length) throw new Error('host capacity exhausted');
    return start(request);
  };
  await assert.rejects(swarm_start({ goal: 'Review' }, exec), /host capacity exhausted/);
  assert.deepEqual(stopped, ['agent-1']);
  host.getProvider = () => ({ prepareContinuable() {}, inheritsParentContext: true });
  await assert.rejects(swarm_start({ goal: 'Review' }, exec), /fresh sessions/);
});

test('DSH status scopes batches and elapsed time to live activations of one root', async () => {
  const { swarm_start, swarm_status, swarm_stop, exec, peers } = harness();
  const first = await swarm_start({ goal: 'private' }, exec);
  await swarm_start({ goal: 'other', count: 1 }, exec);
  await assert.rejects(swarm_status({}, { ...exec, agent: { parent: exec.agent } }), /root/);
  assert.deepEqual(await swarm_status({}, { ...exec, agent: {} }), []);
  const rows = await swarm_status({}, exec);
  assert.deepEqual(rows.map(row => row.batch), [1, 1, 2]);
  assert.ok(rows.every(row => row.elapsedMs >= 0));
  assert.doesNotMatch(JSON.stringify(rows), /private/);
  await swarm_stop({ name: first[0] }, exec);
  peers[1].reject(new Error('failed'));
  await Promise.resolve();
  assert.deepEqual((await swarm_status({}, exec)).map(row => row.name), ['agent-3']);
});
