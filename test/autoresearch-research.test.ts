import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createResearch, researchOperations, withDeadline } from '../use-cases/autoresearch/research-service.js';
import { createCoreBridge } from '../src/core/bridge.js';
import { ServiceRegistry, snapshotServiceRegistry } from '../src/core/services.js';

test('research peers exchange immutable candidates and spend one shared evaluation quota', async t => {
  const outputDir = await mkdtemp(join(tmpdir(), 'anyswarm-research-'));
  t.after(() => rm(outputDir, { recursive: true, force: true }));
  const ownerPatch = Buffer.alloc(28_001, 'a');
  const peerPatch = Buffer.from('revised candidate');
  const patches: Record<string, Buffer> = { one: ownerPatch, two: ownerPatch };
  const evaluated: Buffer[] = [];
  const events: Parameters<NonNullable<Parameters<typeof createResearch>[0]['traceEvent']>>[0][] = [];
  const research = createResearch({
    outputDir, direction: 'max', maxEvaluations: 2, deadlineAt: Date.now() + 8000, evaluationTimeoutMs: 1000,
    signal: new AbortController().signal, traceEvent: event => events.push(event), statusChanged: () => {},
    readPatch: async agentId => Buffer.from(patches[agentId]!),
    evaluator: {
      async train(candidate, _, admitted) {
        evaluated.push(candidate);
        admitted(evaluated.length);
        return { valid: true, score: evaluated.length, feedback: { public: true } };
      },
      async final() { throw new Error('Final evaluation is owned by the Harness'); },
    },
  });
  research.addPeer('one', 'peer-1');
  research.addPeer('two', 'peer-2');
  const services = new ServiceRegistry();
  services.register('research', research.service, { toolMode: 'cli' });
  const bridge = await createCoreBridge({
    runtimeId: 'research', configuration: { host: '127.0.0.1', publicUrl: 'http://127.0.0.1:{port}' },
    registrations: snapshotServiceRegistry(services),
    getAgent: agentId => ['one', 'two'].includes(agentId) ? {
      status: 'idle', profile: 'peer', services: { research: researchOperations }, accessVersion: 1,
    } : undefined,
    recordService() {},
  });
  t.after(() => bridge.close());
  const tokens = new Map(['one', 'two'].map(agentId =>
    [agentId, bridge.credentialsForAgent(agentId).secretEnvironment.ANYSWARM_BRIDGE_TOKEN]));
  let sequence = 0;
  async function call(agentId: string, operation: string, payload = {}, operationId = 'call-' + ++sequence) {
    const response = await fetch(bridge.publicUrl + '/call', {
      method: 'POST', headers: { authorization: 'Bearer ' + tokens.get(agentId) },
      body: JSON.stringify({ operation_id: operationId, service_id: 'research', operation, payload }),
    });
    return response.json();
  }
  const initial = { summary: 'Initial patch' };
  const { result: first } = await call('one', 'submit', initial, 'submit-once');
  patches.one = Buffer.from('mutated workspace');
  assert.deepEqual((await call('one', 'submit', initial, 'submit-once')).result, first);
  assert.equal((await call('one', 'submit', { summary: 'Different intent' }, 'submit-once')).ok, false);
  assert.equal(first.candidate, 'candidate-1');
  assert.equal((await call('two', 'submit', { summary: 'Same patch' })).result.duplicate, true);
  assert.equal((await call('two', 'read_patch', { candidate: first.candidate, offset: 25_000 })).ok, false);
  assert.equal((await call('two', 'publish', { kind: 'review', summary: 'Review', candidate: first.candidate })).ok, false);
  const head = (await call('two', 'read_patch', { candidate: first.candidate, offset: 0 })).result;
  const rest = (await call('two', 'read_patch', { candidate: first.candidate, offset: head.nextOffset })).result;
  assert.equal(rest.nextOffset, null);
  assert.deepEqual(Buffer.concat([Buffer.from(head.data, 'base64'), Buffer.from(rest.data, 'base64')]), ownerPatch);
  assert.equal((await call('two', 'publish', { kind: 'review', summary: 'Review', candidate: first.candidate })).ok, true);
  patches.two = peerPatch;
  const message = { peer: 'one', summary: 'Try a different strategy' };
  const [left, right] = await Promise.all([
    call('two', 'message', message, 'message-once'),
    call('two', 'message', message, 'message-once'),
  ]);
  assert.equal(left.ok, true);
  assert.deepEqual(left.result, right.result);
  assert.equal(events.filter(event => event.operation === 'peer.message').length, 1);
  assert.equal((await call('two', 'publish', { kind: 'finding', summary: 'Conflicting action' }, 'message-once')).ok, false);
  const next = await call('two', 'submit', { summary: 'Revision', basedOn: first.candidate });
  assert.equal(next.result.candidate, 'candidate-2');
  patches.two = Buffer.from('out of quota');
  assert.equal((await call('two', 'submit', { summary: 'No remaining evaluations' })).ok, false);
  await research.drained();
  assert.deepEqual(evaluated, [ownerPatch, peerPatch]);
  assert.equal(research.best()?.id, 'candidate-2');
  assert.deepEqual(await readFile(research.best()!.path), peerPatch);
  const read = events.find(event => event.operation === 'peer.read-patch');
  const review = events.find(event => event.operation === 'peer.review');
  assert.ok(read && review);
  assert.ok(read.seq < review.seq);
  for (const event of [read, review]) {
    assert.equal(event.agentId, 'two');
    assert.equal(event.candidate, first.candidate);
    assert.equal(event.sha256, first.sha256);
  }
  const builtOn = events.find(event => event.operation === 'candidate.built-on');
  assert.equal(builtOn?.basedOn, first.candidate);
  assert.equal(builtOn?.basedOnSha256, first.sha256);
  assert.equal(builtOn?.sha256, next.result.sha256);
});

test('trusted evaluator deadlines settle even when the callback ignores cancellation', async () => {
  const controller = new AbortController();
  const work = withDeadline(controller.signal, () => new Promise(() => {}));
  controller.abort('deadline');
  await assert.rejects(work, /deadline/);
});
