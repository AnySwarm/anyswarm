import assert from 'node:assert/strict';
import test from 'node:test';
import { createSandbox, resolveSandboxConnection } from '../src/core/index.js';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('Sandbox accepts the default settings and a single endpoint alias', () => {
  assert.doesNotThrow(() => createSandbox());
  assert.equal(resolveSandboxConnection({ endpoint: 'https://sandbox.example.test/team/' }).lifecycleBaseUrl,
    'https://sandbox.example.test/team/v1');
  assert.doesNotThrow(() => createSandbox({
    endpoint: 'https://sandbox.example.test/team/', lifecycleBaseUrl: 'https://sandbox.example.test/team/v1',
  }));
  assert.throws(() => createSandbox({
    endpoint: 'https://sandbox.example.test/team/', lifecycleBaseUrl: 'https://sandbox.example.test/other/v1',
  }), /endpoint.*lifecycleBaseUrl/i);
});

test('Sandbox rejects removed exact Workspace quota and endpoint rewriting before allocation', () => {
  assert.throws(() => createSandbox({
    endpoint: 'https://example.test', isolation: { network: 'local-docker', disk: { bytes: 1024, inodes: 10 } },
  }), /inode/i);
  assert.throws(() => createSandbox({
    endpoint: 'https://example.test', endpointHost: 'localhost',
  }), /publish.*endpoint/i);
});

test('an explicit endpoint can replace a malformed saved connection', async t => {
  const [{ mkdtemp, mkdir, writeFile, rm }, { tmpdir }, { join }, { spawnSync }] = await Promise.all([
    import('node:fs/promises'), import('node:os'), import('node:path'), import('node:child_process'),
  ]);
  const home = await mkdtemp(join(tmpdir(), 'anyswarm-connection-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const config = join(home, '.config', 'anyswarm');
  await mkdir(config, { recursive: true, mode: 0o700 });
  await writeFile(join(config, 'opensandbox.json'), '{invalid', { mode: 0o600 });
  const resolver = new URL('../src/core/sandbox/sandbox-connection.js', import.meta.url);
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { resolveSandboxConnection } from ${JSON.stringify(resolver.href)};
    assert.throws(() => resolveSandboxConnection(), /Saved OpenSandbox connection is invalid/);
    assert.equal(resolveSandboxConnection({ endpoint: 'https://replace.example.test' }).lifecycleBaseUrl,
      'https://replace.example.test/v1');
    const { saveSandboxConnection } = await import(${JSON.stringify(resolver.href)});
    const preparedImage = 'sha256:' + 'a'.repeat(64);
    await saveSandboxConnection({ lifecycleBaseUrl: 'http://127.0.0.1:8080', preparedImage, apiKey: 'stored-local-key' });
    assert.equal(Object.hasOwn(resolveSandboxConnection(), 'preparedImage'), false);
    const optIn = { includePreparedImage: true };
    const selected = resolveSandboxConnection({}, undefined, optIn);
    assert.equal(selected.preparedImage, preparedImage);
    assert.equal(selected.image, undefined);
    const different = resolveSandboxConnection({ endpoint: 'https://replace.example.test' }, undefined, optIn);
    assert.equal(different.preparedImage, undefined);
    assert.equal(different.apiKey, undefined);
  `], { env: { HOME: home }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('callback resolution uses explicit, environment and saved settings before network discovery', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-callback-resolution-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const resolver = new URL('../src/core/sandbox/sandbox-connection.js', import.meta.url);
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import os from 'node:os';
    import { syncBuiltinESMExports } from 'node:module';
    import { writeFile } from 'node:fs/promises';
    let calls = 0;
    os.networkInterfaces = () => { calls++; throw new Error('private-network-detail'); };
    syncBuiltinESMExports();
    const { resolveSandboxConnectionWithSources } = await import(${JSON.stringify(resolver.href)});
    const resolve = (input = {}, useSaved = false) => resolveSandboxConnectionWithSources(
      {...input, apiKey: 'controlled-test-key'}, 'PROBE', {useSaved});

    assert.equal(resolve({advertiseHost: '192.0.2.10'}).advertiseHost, '192.0.2.10');
    process.env.ANYSWARM_ADVERTISE_HOST = '192.0.2.11';
    assert.equal(resolve().sources.advertiseHost, 'ANYSWARM_ADVERTISE_HOST');
    assert.equal(resolve({advertiseHost: '192.0.2.10'}).advertiseHost, '192.0.2.10');
    delete process.env.ANYSWARM_ADVERTISE_HOST;
    process.env.ANYSWARM_PROBE_ADVERTISE_HOST = '192.0.2.12';
    assert.equal(resolve().advertiseHost, '192.0.2.12');
    delete process.env.ANYSWARM_PROBE_ADVERTISE_HOST;
    await writeFile(${JSON.stringify(join(directory, 'opensandbox.json'))}, JSON.stringify({
      schema: 1, endpoint: 'http://127.0.0.1:8080/v1', advertiseHost: '192.0.2.13',
      advertiseHostDiscovery: 'docker-network',
    }), {mode: 0o600});
    const saved = resolve({}, true);
    assert.equal(saved.advertiseHost, '192.0.2.13');
    assert.equal(saved.sources.advertiseHost, 'saved');
    assert.equal(saved.advertiseHostDiscovery, 'docker-network');
    assert.equal(resolve({publicUrl: 'http://192.0.2.14:8787/'}).publicUrl, 'http://192.0.2.14:8787');
    process.env.ANYSWARM_RUNTIME_PUBLIC_URL = 'http://192.0.2.15:8787';
    assert.equal(resolve().publicUrl, 'http://192.0.2.15:8787');
    delete process.env.ANYSWARM_RUNTIME_PUBLIC_URL;
    assert.equal(resolve({endpoint: 'https://sandbox.example.test'}).advertiseHost, undefined);
    assert.equal(calls, 0);

    assert.throws(() => resolve(), error => {
      assert.equal(error.code, 'HOST_NETWORK_DISCOVERY_FAILED');
      assert.match(error.message, /ANYSWARM_ADVERTISE_HOST/);
      assert.doesNotMatch(error.message, /private-network-detail/);
      return true;
    });
    assert.equal(calls, 1);
    os.networkInterfaces = () => { calls++; return {docker0: [{family: 'IPv4', address: '172.17.0.1'}]}; };
    syncBuiltinESMExports();
    const discovered = resolve();
    assert.equal(discovered.advertiseHost, '172.17.0.1');
    assert.equal(discovered.sources.advertiseHost, 'docker0');
    assert.equal(calls, 2);
  `], { env: { HOME: process.env.HOME, ANYSWARM_CONFIG_DIR: directory }, encoding: 'utf8', timeout: 5_000 });
  assert.equal(result.status, 0, result.stderr);
});

test('SDK Sandbox handles defer discovery until Runtime callback options are available and retain their connection snapshot', { timeout: 20_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-runtime-callback-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sdk = new URL('../src/core/index.js', import.meta.url);
  const backend = new URL('../src/core/sandbox/opensandbox-backend.js', import.meta.url);
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import os from 'node:os';
    import { syncBuiltinESMExports } from 'node:module';
    import { rm, writeFile } from 'node:fs/promises';
    let calls = 0;
    os.networkInterfaces = () => { calls++; throw new Error('private-network-detail'); };
    syncBuiltinESMExports();
    const { createSandbox, createRuntime, ServiceRegistry, workerImageFor } = await import(${JSON.stringify(sdk.href)});
    const { claimOpenSandboxBackend } = await import(${JSON.stringify(backend.href)});
    // OpenSandbox catches one asynchronous best-effort interface probe during
    // import. Measure AnySwarm construction and claim after that has settled.
    await new Promise(resolve => setImmediate(resolve));
    calls = 0;
    const models = { default: { provider: 'openai', model: 'controlled-model',
      upstream: { url: 'http://127.0.0.1:1/v1/responses', headers: {} } } };
    const options = (sandbox, connection) => ({ sandbox, connection, models,
      profiles: { probe: { model: 'default', image: 'controlled-worker:test', writable: false, services: {} } },
      services: new ServiceRegistry(), maxAgents: 1, outputDir: ${JSON.stringify(join(directory, 'runs'))} });
    const open = async (sandbox, connection) => {
      const runtime = await createRuntime(options(sandbox, connection));
      try { assert.equal(runtime.state, 'open'); }
      finally { assert.equal((await runtime.close()).cleanup, 'complete'); }
    };
    const sandbox = createSandbox();
    assert.equal(calls, 0, 'constructing a Sandbox cannot discover before Runtime options exist');
    const publicUrl = 'http://192.0.2.20:8787/runtime';
    for (const connection of [
      { publicUrl }, { bridge: { publicUrl } }, { modelGateway: { publicUrl } },
      { advertiseHost: '192.0.2.21' }, { modelGateway: { advertiseHost: '192.0.2.22' } },
    ]) await open(sandbox, connection);
    assert.throws(() => createSandbox({ publicUrl }), /only Sandbox settings/);
    await assert.rejects(createRuntime(options(sandbox, {
      bridge: { publicUrl }, modelGateway: { publicUrl: 'http://192.0.2.23:8787' },
    })), /must use the same connection.publicUrl/);
    const worker = options(sandbox, { publicUrl });
    worker.profiles.probe.image = workerImageFor();
    await assert.rejects(createRuntime(worker), error => {
      assert.equal(error.code, 'LOCAL_EXECUTOR_UNAVAILABLE');
      assert.match(error.message, /No local pi executable was found/);
      return true;
    });
    assert.equal(calls, 0);

    process.env.ANYSWARM_RUNTIME_PUBLIC_URL = publicUrl;
    await assert.rejects(createRuntime(options(sandbox)), error => {
      assert.equal(error.code, 'INVALID_CONTRACT');
      assert.match(error.message, /Could not inspect host network interfaces/);
      assert.doesNotMatch(error.message, /private-network-detail/);
      return true;
    });
    assert.equal(calls, 1, 'a later environment value cannot replace the Sandbox snapshot');
    const configured = createSandbox();
    delete process.env.ANYSWARM_RUNTIME_PUBLIC_URL;
    await open(configured);
    assert.equal(calls, 1);

    const savedPath = ${JSON.stringify(join(directory, 'opensandbox.json'))};
    await writeFile(savedPath, JSON.stringify({ schema: 1, endpoint: 'http://127.0.0.1:8080/v1', publicUrl }), { mode: 0o600 });
    const saved = createSandbox();
    await writeFile(savedPath, '{invalid', { mode: 0o600 });
    await open(saved);
    assert.equal(calls, 1, 'claim does not reload a changed saved connection');
    await rm(savedPath);

    assert.throws(() => claimOpenSandboxBackend(sandbox, { models }), error => {
      assert.equal(error.code, 'HOST_NETWORK_DISCOVERY_FAILED');
      assert.doesNotMatch(error.message, /private-network-detail/);
      return true;
    });
    os.networkInterfaces = () => { calls++; return {}; };
    syncBuiltinESMExports();
    assert.equal(claimOpenSandboxBackend(sandbox, { models }).callback.publicUrl, 'http://172.17.0.1:{port}');
    os.networkInterfaces = () => { calls++; return { docker0: [{ family: 'IPv4', address: '172.22.0.1' }] }; };
    syncBuiltinESMExports();
    assert.equal(claimOpenSandboxBackend(sandbox, { models }).callback.publicUrl, 'http://172.22.0.1:{port}');
    assert.equal(calls, 4);

    const provider = createSandbox({ provider: { id: 'controlled-provider', version: '1', capabilities: {},
      async preflight() { assert.fail('No provider preflight is needed to claim configuration'); },
      openManager() { assert.fail('No Sandbox is allocated'); }, async prepareSandbox() {} } });
    assert.equal(claimOpenSandboxBackend(provider, { models }).callback.publicUrl, 'http://172.17.0.1:{port}');
    assert.equal(calls, 4, 'the Provider path retains its callback behavior without host discovery');
  `], { env: { HOME: process.env.HOME, PATH: directory, ANYSWARM_CONFIG_DIR: directory, OPEN_SANDBOX_API_KEY: 'controlled-test-key' },
    encoding: 'utf8', timeout: 15_000 });
  assert.equal(result.status, 0, result.stderr);
});

test('managed provider key loading does not rediscover an explicit Runtime callback', {
  timeout: 15_000, skip: process.platform !== 'linux' ? 'The controlled provider fixture uses Linux flock.' : false,
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-provider-key-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'docker'), `#!/bin/sh
case "$1" in
  context) printf '[{"Endpoints":{"docker":{"Host":"unix:///dev/null"}}}]';;
  info) printf '{"OSType":"linux","SecurityOptions":[]}';;
  network) printf '[]';;
  container) echo 'No such container' >&2; exit 1;;
  image|pull|inspect) exit 1;;
  ps) exit 0;;
  *) exit 1;;
esac
`, { mode: 0o700 });
  const environment = new URL('../scripts/local-environment.js', import.meta.url);
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import os from 'node:os';
    import { createServer } from 'node:net';
    import { readFile, stat } from 'node:fs/promises';
    import { join } from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    let calls = 0;
    os.homedir = () => ${JSON.stringify(directory)};
    os.networkInterfaces = () => { calls++; throw new Error('private-network-detail'); };
    syncBuiltinESMExports();
    const { ensureLocalProvider } = await import(${JSON.stringify(environment.href)});
    await new Promise(resolve => setImmediate(resolve));
    calls = 0;
    const server = createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    await assert.rejects(ensureLocalProvider({ lifecycleBaseUrl: 'http://127.0.0.1:' + port + '/v1',
      publicUrl: 'http://192.0.2.20:8787' }), error => {
      assert.equal(error.code, 'PROVIDER_EXECD_PULL_FAILED');
      assert.equal(error.cleanup.status, 'complete');
      return true;
    });
    assert.equal(calls, 0);
    const keyPath = join(${JSON.stringify(directory)}, '.cache/anyswarm/opensandbox', 'port-' + port + '.key');
    assert.match(await readFile(keyPath, 'utf8'), /^[a-f0-9]{64}$/);
    assert.equal((await stat(keyPath)).mode & 0o077, 0);
  `], { env: { HOME: process.env.HOME, PATH: directory + ':' + (process.env.PATH ?? '/usr/bin:/bin'), ANYSWARM_CONFIG_DIR: directory },
    encoding: 'utf8', timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /private-network-detail/);
});

test('setup and doctor distinguish network discovery from trusted configuration failures', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-network-diagnostic-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const preload = join(directory, 'network.mjs');
  await writeFile(preload, `import os from 'node:os';
    import {syncBuiltinESMExports} from 'node:module';
    os.networkInterfaces = () => { throw new Error('private-network-detail'); };
    syncBuiltinESMExports();\n`);
  const config = join(directory, 'config.mjs');
  await writeFile(config, `throw Object.assign(new Error('private-config-detail'), {code: 'HOST_NETWORK_DISCOVERY_FAILED'});\n`);
  const cli = fileURLToPath(new URL('../scripts/anyswarm.js', import.meta.url));
  const env = { HOME: process.env.HOME, PATH: directory, ANYSWARM_CONFIG_DIR: directory,
    OPEN_SANDBOX_API_KEY: 'controlled-test-key' };
  for (const command of ['setup', 'doctor']) {
    const run = (args: string[] = [], extra: Record<string, string> = {}) => {
      const result = spawnSync(process.execPath, ['--import', preload, cli, command, ...args], {
        env: {...env, ...extra}, encoding: 'utf8', timeout: 5_000,
      });
      assert.equal(result.status, 1, result.stderr);
      assert.doesNotMatch(result.stdout + result.stderr, /private-network-detail|private-config-detail|controlled-test-key/);
      return JSON.parse(result.stdout);
    };
    const network = run();
    const failure = network.checks.find(check => check.id === 'host.network-discovery');
    assert.ok(failure, JSON.stringify(network));
    assert.match(failure.detail, /network interfaces/);
    assert.match(failure.remedy, /ANYSWARM_ADVERTISE_HOST.*ANYSWARM_RUNTIME_PUBLIC_URL/);
    assert.ok(!network.checks.some(check => check.id === 'config'));

    const configured = run([], {ANYSWARM_ADVERTISE_HOST: '192.0.2.10'});
    assert.ok(configured.checks.some(check => check.id === 'host.docker-engine'));
    assert.ok(configured.checks.some(check => check.id === 'config.executor'));
    assert.ok(!configured.checks.some(check => check.id === 'host.network-discovery'));

    const publicUrl = 'http://192.0.2.20:8787/runtime/';
    for (const connection of [
      { publicUrl },
      { bridge: { publicUrl } },
      { modelGateway: { publicUrl } },
      { bridge: { publicUrl }, modelGateway: { publicUrl } },
    ]) {
      const callbackConfig = join(directory, 'callback-config.mjs');
      await writeFile(callbackConfig, `export default ${JSON.stringify({ connection })};\n`);
      const callback = run(['--config', callbackConfig]);
      assert.equal(callback.connection?.callbackOrigin, new URL(publicUrl).origin, JSON.stringify(callback));
      assert.equal(callback.checks.find(check => check.id === 'config.runtime')?.ok, true, JSON.stringify(callback));
      assert.ok(callback.checks.some(check => check.id === 'host.docker-engine'));
      assert.ok(!callback.checks.some(check => check.id === 'host.network-discovery'));
    }

    const badConfig = run(['--config', config]);
    assert.match(badConfig.checks.find(check => check.id === 'config').detail, /project configuration/);
    assert.ok(!badConfig.checks.some(check => check.id === 'host.network-discovery'));
  }
});
