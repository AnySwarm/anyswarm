import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { openRecord } from '../../src/analysis/index.js';
import { defineSwarm, type Agent, type SafetyEnvelope } from '../../src/build/index.js';
import { directoryArtifacts, directoryProvider, processExecutor } from '../../src/process/index.js';
import { createHost } from '../../src/run/index.js';

const id = (requestId: string) => ({ requestId });
const limits: SafetyEnvelope = {
  maxMembers: 1, maxConcurrent: 1, maxQueue: 1, maxActivations: 2, maxSubscriptions: 0,
  maxRedeliveries: 0, deadlineMs: 10000, turnMs: 5000,
};
const agent: Agent = { kind: 'agent', run: 'run', id: 'worker', generation: 1 };

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'swarm-artifacts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'workers');
  const output = join(dir, 'published');
  const provider = directoryProvider({ root });
  const config = { root, output, maxBytes: 10, paths: ['out/answer'] };
  return { provider, config, dir, root, output };
}

test('a real worker publishes only the allowlist after stop and before lease release', async t => {
  const { provider, config, root, output } = await setup(t);
  const worker = `
    const fs = require('node:fs');
    const input = require('node:readline').createInterface({ input: process.stdin });
    input.once('line', raw => {
      const [{ medium }] = JSON.parse(raw).bindings;
      fs.mkdirSync('out', { mode: 0o700 });
      fs.writeFileSync('out/answer', Buffer.from([0,255,1]), { mode: 0o600 });
      fs.writeFileSync('out/private', 'do not publish');
      console.log(JSON.stringify({ method: 'invoke', args: [
        medium, 'append', { topic: 'done', data: true }, {requestId:'done'}
      ] }));
      input.once('line', () => input.close());
    });`;
  const host = createHost({ profiles: { worker: {
    provider, artifacts: directoryArtifacts(config),
    executor: processExecutor({ root, command: process.execPath, args: ['-e', worker] }),
  } } });
  const handle = await host.start(defineSwarm({
    name: 'artifact',
    async setup(env) {
      const stream = await env.mount('stream', {
        ownership: 'owned', adapter: 'm1.stream', config: { topics: ['done'] },
      }, id('stream'));
      const a = await env.spawn({ name: 'worker', profile: 'worker' }, id('member'));
      await env.bind(a, stream, [{ topic: 'done', ops: ['append'] }], { ...id('bind'), ifVersion: 0 });
      await env.finishOn({ medium: stream, topic: 'done' }, id('finish'));
      await env.activate(a, null, id('first'));
    },
  }), null, limits, id('start'));
  const report = await handle.result();
  assert.equal(report.outcome, 'completed');
  assert.equal(report.artifacts, 'published');
  assert.equal(report.resources, 'released');
  const files = await readdir(output);
  assert.equal(files.length, 1);
  const saved = join(output, files[0]);
  assert.equal((await stat(saved)).mode & 0o777, 0o600);
  const bytes = await readFile(saved);
  assert.deepEqual(JSON.parse(bytes.toString()).files, [{ path: 'out/answer', base64: 'AP8B' }]);
  const exported = await handle.exportRecord();
  assert.doesNotMatch(Buffer.from(exported).toString(), /out\/answer|AP8B|do not publish/);
  const record = openRecord(exported);
  assert.equal(record.verify().verdict, 'consistent');
  const events = [...record.history()];
  const publication = events.find(e => e.kind === 'artifact.published')!;
  assert.deepEqual(publication.data, { digest: createHash('sha256').update(bytes).digest('hex') });
  assert.ok(events.find(e => e.kind === 'agent.stopped')!.seq < publication.seq);
  assert.ok(publication.seq < events.find(e => e.kind === 'resource.released')!.seq);
  assert.deepEqual(await readdir(root), ['leases.sqlite']);
});

test('freeze is scoped to a stopped allocation and publication retries never replace a conflict', async t => {
  const { provider, config, root, output } = await setup(t);
  const sink = directoryArtifacts(config);
  const lease = await provider.allocate(agent, id('one'), new AbortController().signal);
  const path = join(provider.workspace(lease), 'out');
  await mkdir(path, { mode: 0o700 });
  const file = join(path, 'answer');
  await writeFile(file, 'before', { mode: 0o600 });
  const executor = processExecutor({ root, command: process.execPath });
  await executor.open(agent, lease);
  assert.equal(await sink.freeze(lease, id('freeze-one')), 'unknown');
  assert.equal(await executor.stop(agent, id('stop')), 'stopped');
  const other = await provider.allocate({ ...agent, id: 'two' }, id('two'), new AbortController().signal);
  await mkdir(join(provider.workspace(other), 'out'), { mode: 0o700 });
  await writeFile(join(provider.workspace(other), 'out/answer'), 'second', { mode: 0o600 });
  assert.equal(await sink.freeze(other, id('freeze-one')), 'unknown');
  assert.equal(await sink.freeze({ ...lease, generation: 2 }, id('freeze-one')), 'unknown');
  const frozen = await sink.freeze(lease, id('freeze-one'));
  assert.ok(frozen !== 'unknown');
  const { snapshotId } = frozen;
  await writeFile(file, 'after');
  assert.deepEqual(await sink.freeze(lease, id('freeze-one')), frozen);
  assert.equal(await sink.publish(snapshotId, id('publish-two')), 'unknown');
  assert.equal(await sink.publish('../other', id('publish-one')), 'unknown');
  const dest = join(output, snapshotId + '.json');
  await writeFile(dest, 'conflict', { mode: 0o600 });
  const publish = () => sink.publish(snapshotId, id('publish-one'));
  assert.equal(await publish(), 'unknown');
  assert.equal(await readFile(dest, 'utf8'), 'conflict');
  await unlink(dest);
  const [receipt, again] = await Promise.all([publish(), publish()]);
  assert.ok(receipt !== 'unknown');
  assert.deepEqual(receipt, again);
  const body = JSON.parse(await readFile(dest, 'utf8'));
  assert.equal(Buffer.from(body.files[0].base64, 'base64').toString(), 'before');
  await provider.release(lease, id('release'));
  assert.deepEqual(await publish(), receipt);
  await writeFile(dest, 'tampered');
  assert.equal(await publish(), 'unknown');
  assert.equal(await readFile(dest, 'utf8'), 'tampered');
});

test('reject invalid destinations, traversal, links, public files and aggregate overflow', async t => {
  const { provider, config, root, dir, output } = await setup(t);
  for (const paths of [[], ['../answer'], ['a/./b'], ['x//y'], ['a\\b'], ['/etc/hosts'], ['x', 'x']]) {
    assert.throws(() => directoryArtifacts({ ...config, paths }), { code: 'INVALID' });
  }
  assert.throws(() => directoryArtifacts({ ...config, output: join(root, 'exports') }), { code: 'INVALID' });
  assert.throws(() => directoryArtifacts({ ...config, maxBytes: 0 }), { code: 'INVALID' });
  await mkdir(output, { mode: 0o700 });
  await chmod(output, 0o755);
  assert.throws(() => directoryArtifacts(config), { code: 'DENIED' });
  await chmod(output, 0o700);
  await symlink(output, join(dir, 'alias'));
  assert.throws(() => directoryArtifacts({ ...config, output: join(dir, 'alias') }));
  const lease = await provider.allocate(agent, id('one'), new AbortController().signal);
  const workspace = provider.workspace(lease);
  const path = join(workspace, 'out');
  const source = join(dir, 'answer');
  await writeFile(source, 'secret', { mode: 0o600 });
  const sink = directoryArtifacts(config);
  const freeze = () => sink.freeze(lease, id('freeze-one'));
  await symlink(dir, path);
  assert.equal(await freeze(), 'unknown');
  await unlink(path);
  await mkdir(path, { mode: 0o700 });
  const file = join(path, 'answer');
  for (const attach of [symlink, link]) {
    await attach(source, file);
    assert.equal(await freeze(), 'unknown');
    await unlink(file);
  }
  await writeFile(file, '123456');
  await chmod(file, 0o644);
  assert.equal(await freeze(), 'unknown');
  await chmod(file, 0o600);
  await writeFile(join(path, 'too'), '12345', { mode: 0o600 });
  const tooMuch = directoryArtifacts({ ...config, paths: ['out/answer', 'out/too'] });
  assert.equal(await tooMuch.freeze(lease, id('freeze-one')), 'unknown');
  assert.deepEqual(await readdir(output), []);
});

test('missing required files retain resources for live reconciliation', async t => {
  const { provider, config, root } = await setup(t);
  let workspace!: string;
  const host = createHost({ profiles: { worker: {
    provider: {
      ...provider,
      async allocate(agent, req, signal) {
        const lease = await provider.allocate(agent, req, signal);
        workspace = provider.workspace(lease);
        return lease;
      },
    },
    artifacts: directoryArtifacts(config), executor: processExecutor({ root, command: process.execPath }),
  } } });
  const handle = await host.start(defineSwarm({
    name: 'missing',
    async setup(env) { await env.spawn({ name: 'worker', profile: 'worker' }, id('spawn')); },
    async controller(env) { await env.finish(null, id('finish')); },
  }), null, limits, id('run'));
  const prior = await handle.result();
  assert.equal(prior.execution, 'stopped');
  assert.equal(prior.resources, 'pending');
  assert.equal(prior.artifacts, 'incomplete');
  const path = join(workspace, 'out');
  await mkdir(path, { mode: 0o700 });
  await writeFile(join(path, 'answer'), 'recovered', { mode: 0o600 });
  const after = await handle.reconcile(id('retry'));
  assert.equal(after.artifacts, 'published');
  assert.equal(after.resources, 'released');
  assert.deepEqual(await readdir(root), ['leases.sqlite']);
});
