import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const tutorials = [
  ['first-harness', 'firstHarnessConfig'],
  ['parallel-swarm', 'parallelSwarmConfig'],
] as const;

function load(name: string, factory: string, configDirectory: string, settings: Record<string, string> = {}) {
  const module = new URL(`../examples/${name}/config.js`, import.meta.url).href;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
    `const module = await import(${JSON.stringify(module)}); console.log(JSON.stringify(module[${JSON.stringify(factory)}]()));`], {
    encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, ANYSWARM_CONFIG_DIR: configDirectory,
      ANYSWARM_MODEL_URL: 'https://model.example.test/v1/responses',
      ANYSWARM_MODEL_ID: 'configured-model', ...settings },
  }));
}

test('SDK tutorials inherit the saved Sandbox executor and connection, with explicit environment overrides', async t => {
  const root = await mkdtemp(join(tmpdir(), 'anyswarm-tutorial-settings-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const kind of ['pi', 'codex']) {
    const directory = join(root, kind);
    await mkdir(directory);
    await writeFile(join(directory, 'opensandbox.json'), JSON.stringify({
      schema: 1, endpoint: 'https://sandbox.example.test/v1', apiKey: 'saved-test-token',
      publicUrl: 'https://callback.example.test', useServerProxy: true, egressMode: 'dns+nft',
      localExecutor: { kind, entry: '/opt/test-executor' },
    }), { mode: 0o600 });
    for (const [name, factory] of tutorials) {
      const inherited = load(name, factory, directory);
      assert.equal(inherited.executor, kind, name);
      assert.equal(inherited.sandbox.lifecycleBaseUrl, 'https://sandbox.example.test/v1', name);
      assert.equal(inherited.sandbox.apiKey, 'saved-test-token', name);
      assert.equal(inherited.sandbox.useServerProxy, true, name);
      assert.equal(inherited.sandbox.egressMode, 'dns+nft', name);
      assert.equal(inherited.connection.publicUrl, 'https://callback.example.test', name);
      assert.equal(inherited.models.default.model, 'configured-model', name);
      assert.equal(inherited.connection.modelGateway.maxOutputTokens === null, kind === 'codex', name);
      assert.match(inherited.image, new RegExp(kind), name);

      const override = load(name, factory, directory, {
        ANYSWARM_EXECUTOR: kind === 'pi' ? 'codex' : 'pi',
        ANYSWARM_WORKER_IMAGE: 'explicit-worker:tested', ANYSWARM_MODEL_PROVIDER: 'chosen-provider',
        ANYSWARM_MODEL_TOKEN: 'explicit-test-token', ANYSWARM_RUNTIME_PUBLIC_URL: 'https://explicit-callback.example.test',
      });
      assert.notEqual(override.executor, kind, name);
      assert.equal(override.image, 'explicit-worker:tested', name);
      assert.equal(override.models.default.provider, 'chosen-provider', name);
      assert.equal(override.models.default.upstream.headers.authorization, 'Bearer explicit-test-token', name);
      assert.equal(override.connection.publicUrl, 'https://explicit-callback.example.test', name);
    }
  }
});

test('SDK tutorials reject a Codex Chat Completions route before allocating resources', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-tutorial-protocol-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [name, factory] of tutorials) {
    assert.throws(() => load(name, factory, directory, {
      ANYSWARM_LIFECYCLE_URL: 'https://sandbox.example.test/v1',
      ANYSWARM_EXECUTOR: 'codex', ANYSWARM_MODEL_PROTOCOL: 'chat-completions',
    }), error => /[Cc]odex|Responses/.test(error.stderr));
    const pi = load(name, factory, directory, {
      ANYSWARM_LIFECYCLE_URL: 'https://sandbox.example.test/v1',
      ANYSWARM_EXECUTOR: 'pi', ANYSWARM_MODEL_PROTOCOL: 'chat-completions', ANYSWARM_CONTEXT_WINDOW: '32768',
    });
    assert.equal(pi.models.default.protocol, 'chat-completions', name);
    assert.equal(pi.models.default.capabilities.contextWindow, 32768, name);
  }
});

test('Parallel Swarm common environment settings override its scoped fallbacks', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-parallel-settings-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = load('parallel-swarm', 'parallelSwarmConfig', directory, {
    ANYSWARM_LIFECYCLE_URL: 'https://sandbox.example.test/v1',
    ANYSWARM_EXECUTOR: 'pi', ANYSWARM_WORKER_IMAGE: 'common:tested',
    ANYSWARM_PARALLEL_SWARM_MODEL_URL: 'https://unused.example.test/v1/responses',
    ANYSWARM_PARALLEL_SWARM_MODEL_ID: 'unused-model', ANYSWARM_PARALLEL_SWARM_EXECUTOR: 'codex',
    ANYSWARM_PARALLEL_SWARM_IMAGE: 'unused:tested',
  });
  assert.equal(config.executor, 'pi');
  assert.equal(config.image, 'common:tested');
  assert.equal(config.models.default.model, 'configured-model');
  assert.equal(config.models.default.upstream.url, 'https://model.example.test/v1/responses');
});
