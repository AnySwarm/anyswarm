import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { openSandbox } from '../src/native/sandbox.js';
import { createLifecycleProvider } from './fixtures/core-lifecycle-provider.js';

async function fixture(t, overrides = {}) {
  const root = await mkdtemp(join(tmpdir(), 'native-sandbox-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, 'project');
  const shared = join(root, 'run');
  await mkdir(cwd);
  await mkdir(shared);
  const git = (...args) => execFileSync('git', args, { cwd });
  const events = [];
  const options = { cwd, shared, run: 'r1', member: 'a1', event: e => events.push(e) };
  const starts = [], prompts = [];
  const bytes = Buffer.from('isolated result');
  const provider = await createLifecycleProvider(t, {
    ...overrides,
    onStart(body, reply) { starts.push(body); overrides.onStart?.(body, reply); },
    onRpc(message) {
      if (message.type === 'prompt') prompts.push(message);
    },
    onCollect() {
      return { records: [
        { type: 'file', path: 'source.txt', bytes: bytes.length, mode: 0o644 },
        { type: 'chunk', data: bytes.toString('base64') },
        { type: 'fileEnd', sha256: createHash('sha256').update(bytes).digest('hex') },
        { type: 'end', totalBytes: bytes.length, fileCount: 1, directoryCount: 0 },
      ] };
    },
  });
  provider.allowDeletion();
  const env = {
    ANYSWARM_MODEL_ID: 'k3', ANYSWARM_MODEL_PROVIDER: 'kimi_proxy', ANYSWARM_MODEL_TOKEN: 'test-gateway-secret',
    ANYSWARM_MODEL_URL: 'http://127.0.0.1:1/v1/responses', ANYSWARM_CONFIG_DIR: root, ANYSWARM_EXECUTOR: 'pi',
    ANYSWARM_ADVERTISE_HOST: '192.0.2.1', ANYSWARM_WORKER_IMAGE: 'fixture',
    OPEN_SANDBOX_ENDPOINT: provider.url, OPEN_SANDBOX_API_KEY: provider.apiKey,
    ANYSWARM_RUNTIME_PUBLIC_URL: '', ANYSWARM_ENDPOINT_HOST: '',
  };
  for (const [key, value] of Object.entries(env)) {
    const saved = process.env[key];
    process.env[key] = value;
    t.after(() => { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; });
  }
  return { options, git, events, starts, prompts, provider };
}

test('sandbox uses the SDK to seed tracked edits and export an isolated result without editing the checkout', { timeout: 30000 }, async t => {
  const { options, git, events, starts, prompts, provider } = await fixture(t);
  const source = join(options.cwd, 'source.txt');
  git('init', '-q');
  await writeFile(source, 'staged');
  git('add', 'source.txt');
  await writeFile(source, 'local edit');
  await writeFile(join(options.cwd, 'private'), 'private');
  await symlink('private', join(options.cwd, 'untracked-link'));
  const session = await openSandbox(options);
  try {
    assert.deepEqual(Object.keys(starts[0].files), ['source.txt']);
    assert.equal(Buffer.from(starts[0].files['source.txt'].data, 'base64').toString(), 'local edit');
    assert.ok(!JSON.stringify(starts).includes('test-gateway-secret'));
    assert.equal(starts[0].writable, true);
    assert.equal(events[0].type, 'started');
    await session.send('Fix the issue');
    assert.equal(prompts.length, 1);
    assert.ok(!events.some(e => e.type === 'idle'));
    provider.publish({ type: 'agent_start' });
    provider.publish({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], stopReason: 'stop' } });
    provider.publish({ type: 'agent_settled' });
    for (let n = 0; n < 100 && !events.some(e => e.type === 'idle'); n++) await delay(30);
    assert.deepEqual(events.slice(-2), [{ type: 'output', text: 'done' }, { type: 'idle' }]);
    await session.send('Continue');
    await session.interrupt();
    assert.equal(events.at(-1).type, 'idle');
    assert.equal(prompts.length, 2);
  } finally {
    await session.stop();
  }
  const directory = join(options.shared, 'sandbox-a1');
  const [run] = await readdir(directory);
  const [agent] = JSON.parse(await readFile(join(directory, run, 'runtime.json'), 'utf8')).agents;
  const artifact = join(directory, run, agent.agentId, 'artifacts', 'files');
  assert.equal(await readFile(join(artifact, 'source.txt'), 'utf8'), 'isolated result');
  assert.equal(events.at(-1).text, `Isolated project exported to ${artifact}`);
  assert.equal(await readFile(source, 'utf8'), 'local edit');
});

test('sandbox rejects unsafe snapshot sources before allocating resources', async t => {
  const { options, git, provider } = await fixture(t);
  await assert.rejects(openSandbox(options), /Git/);
  git('init', '-q');
  await writeFile(join(options.cwd, '.env'), 'SECRET=unsafe');
  git('add', '.env');
  await assert.rejects(openSandbox({ ...options, member: 'a2' }), /sensitive/);
  assert.equal(provider.allocations(), 0);
});

test('sandbox keeps its Core handle until cleanup succeeds', { timeout: 30000 }, async t => {
  let stopped = false;
  const { options, git } = await fixture(t, { onStop: () => ({ stopped }) });
  git('init', '-q');
  const session = await openSandbox(options);
  try {
    await assert.rejects(session.stop(), /cleanup pending/);
  } finally {
    stopped = true;
    await session.stop();
  }
});

test('cancelling snapshot preparation prevents remote allocation', async t => {
  const { options, git, provider } = await fixture(t);
  git('init', '-q');
  const cancel = new AbortController();
  const opening = openSandbox({ ...options, signal: cancel.signal });
  cancel.abort();
  await assert.rejects(opening, { name: 'AbortError' });
  assert.equal(provider.allocations(), 0);
});

test('stopping during a remote create fences subsequent project transfer', { timeout: 30000 }, async t => {
  const cancel = new AbortController();
  const { options, git, starts, provider } = await fixture(t, {
    onCreate() { cancel.abort(); },
  });
  git('init', '-q');
  await writeFile(join(options.cwd, 'source.txt'), 'private working bytes');
  git('add', 'source.txt');
  const session = await openSandbox({ ...options, signal: cancel.signal }).catch(() => undefined);
  await session?.stop();
  assert.equal(provider.allocations(), 1);
  assert.equal(starts.length, 0);
});
