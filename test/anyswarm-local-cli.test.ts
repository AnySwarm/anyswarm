import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { preparePackageArchive } from './fixtures/notes-installed-package.js';

const cli = fileURLToPath(new URL('../scripts/anyswarm.js', import.meta.url));
const setup = fileURLToPath(new URL('../../scripts/setup', import.meta.url));
const nativeDockerInfo = JSON.stringify({ OSType: 'linux', Architecture: process.arch === 'x64' ? 'x86_64' : 'aarch64', SecurityOptions: [] });
const nativeImageArch = process.arch === 'x64' ? 'amd64' : 'arm64';

test('the homepage install command and both Quickstarts install the CLI globally with npm', async t => {
  const website = new URL('../../website/src/components/InstallBar.astro', import.meta.url);
  const source = await readFile(website, 'utf8').catch(() => null);
  if (!source) return t.skip('The website is outside the installed package.');
  const release: { version: string } = JSON.parse(await readFile(new URL('../../website/docs-release.json', import.meta.url), 'utf8'));
  assert.match(release.version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  const homepageCommand = 'npm install -g @anyswarm/core@' + release.version;
  assert.doesNotMatch(source, /install\.sh/);
  await assert.rejects(readFile(new URL('../../website/public/install.sh', import.meta.url)), { code: 'ENOENT' });
  assert.match(source, /docHref\(lang, 'reference\/api'\)/);
  for (const locale of ['en', 'zh']) {
    // Source guides describe main and can offer latest/next explicitly. The
    // homepage and stable guides stay pinned to the reviewed release manifest.
    const guide = await readFile(new URL('../../docs/' + locale + '/quickstart.md', import.meta.url), 'utf8');
    assert.doesNotMatch(guide, /install\.sh/);
    assert.ok(guide.split('\n').includes('npm install -g @anyswarm/core'), locale + ' source Quickstart');
    const output = new URL('../../website/dist/' + (locale === 'zh' ? 'zh/' : '') + 'index.html', import.meta.url);
    const html = await readFile(output, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (html === null) {
      t.diagnostic(locale + ' rendered homepage is checked by the required Website build.');
    } else {
      const renderedCommand = html.match(/<span\b[^>]*\bdata-install-cmd(?:=[^>]*)?>([^<]+)<\/span>/)?.[1]?.trim();
      assert.equal(renderedCommand, homepageCommand, locale + ' stable homepage');
    }
  }
});

test('the release package installs by name as a global CLI and a project SDK without pulling in the Pi coding agent', { timeout: 120_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-npm-install-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { archive } = await preparePackageArchive(directory);
  const run = promisify(execFile);
  const manifest = JSON.parse((await run('tar', ['-xOf', archive, 'package/package.json'])).stdout);
  const bytes = await readFile(archive);
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  const server = createServer((request, response) => {
    if (decodeURIComponent(request.url ?? '') === '/@anyswarm/core') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        name: manifest.name, 'dist-tags': { latest: manifest.version },
        versions: { [manifest.version]: {
          ...manifest, _hasShrinkwrap: true, dist: { tarball: registry + '/core.tgz', integrity },
        } },
      }));
    } else if (request.url === '/core.tgz') {
      response.writeHead(200).end(bytes);
    } else {
      response.writeHead(307, { Location: 'https://registry.npmjs.org' + request.url }).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const registry = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const project = join(directory, 'project');
  await mkdir(project);
  await writeFile(join(project, 'package.json'), '{"private":true,"type":"module"}\n');
  const prefix = join(directory, 'global');
  const env = { ...process.env, npm_config_offline: 'false', PATH: join(prefix, 'bin') + ':' + process.env.PATH };
  const install = async (args: string[]) => {
    const { stderr } = await run('npm', ['install', ...args, '@anyswarm/core', '--registry', registry], { cwd: project, env });
    assert.doesNotMatch(stderr, /npm warn (deprecated|install-scripts)/i);
  };
  await install([]);
  await install(['-g', '--prefix', prefix]);
  const lock = JSON.parse(await readFile(join(project, 'package-lock.json'), 'utf8'));
  assert.equal(Object.keys(lock.packages).some(path => path.endsWith('/@earendil-works/pi-coding-agent')), false);
  const globalEntry = join(prefix, 'bin/anyswarm');
  const npmEntry = join(prefix, 'lib/node_modules/@anyswarm/core/dist/scripts/anyswarm.js');
  assert.equal(await realpath(globalEntry), await realpath(npmEntry));
  assert.deepEqual(await readdir(join(prefix, 'bin')), ['anyswarm']);
  assert.deepEqual(await readdir(join(project, 'node_modules/.bin')), ['anyswarm']);

  const bundledWorkerCli = join(prefix, 'lib/node_modules/@anyswarm/core/dist/scripts/swarm.js');
  const { stdout: workerHelp } = await run(process.execPath, [bundledWorkerCli, 'service', '--help'], { cwd: project, env });
  assert.match(workerHelp, /swarm service/);

  await run('npm', ['install', '-g', '--prefix', prefix, '--ignore-scripts', '--no-audit', '--no-fund', archive], { cwd: project, env });
  await install(['-g', '--prefix', prefix]);
  assert.equal(await realpath(globalEntry), await realpath(npmEntry));
  assert.deepEqual(await readdir(join(prefix, 'bin')), ['anyswarm']);
  assert.deepEqual(await readdir(join(prefix, 'lib')), ['node_modules']);
  const { stdout: local } = await run('npm', ['exec', '--', 'anyswarm', '--version'], { cwd: project, env });
  const { stdout: global } = await run(globalEntry, ['--version'], { cwd: directory, env });
  assert.equal(local.trim(), manifest.version);
  assert.equal(global.trim(), manifest.version);
  {
    const { stdout } = await run(globalEntry, ['update'], { cwd: project, env });
    const report = JSON.parse(stdout);
    assert.equal(report.ok, true);
    assert.equal(report.result, 'preserved');
    assert.equal(report.source, 'npm global');
    assert.equal(report.path, globalEntry);
    assert.match(report.detail, /npm install -g --prefix .* @anyswarm\/core@latest/);
  }
  await run(process.execPath, ['--input-type=module', '-e',
    "import {createSandbox} from '@anyswarm/core'; if (typeof createSandbox !== 'function') process.exit(1)"], { cwd: project, env });
  if (process.env.ANYSWARM_TEST_NPM_AUDIT === '1') {
    const { stdout } = await run('npm', ['audit', '--omit=dev', '--registry', 'https://registry.npmjs.org'], { cwd: project, env });
    t.diagnostic(stdout.trim());
  }
});

test('fresh setup and doctor detect local prerequisites together', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-fresh-local-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const command of ['setup', 'doctor']) {
    const result = spawnSync(process.execPath, [cli, command], {
      encoding: 'utf8', timeout: 5_000, env: { HOME: directory, PATH: directory },
    });
    assert.equal(result.status, 1, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.mode, 'local');
    assert.equal(report.lifecycleSource, 'default');
    assert.ok(report.checks.some(check => check.id.startsWith('host.') && check.detail.includes(process.arch)));
    const docker = report.checks.find(check => check.id === 'host.docker-engine');
    assert.equal(docker?.ok, false);
    assert.match(docker.detail, /Docker CLI.*PATH/);
    const executor = report.checks.find(check => check.id === 'config.executor');
    assert.equal(executor?.ok, false);
    assert.match(executor.remedy, /anyswarm setup --backend pi/);
    assert.match(executor.remedy, /anyswarm setup --backend codex/);
    assert.deepEqual(report.tooling.map(check => [check.id, check.ok]), [['host.npm', false], ['host.git', false]]);
    assert.equal(report.model.configuration, 'missing');
    assert.match(report.model.remedy, /ANYSWARM_MODEL_URL/);
    assert.ok(!report.checks.some(check => check.id.startsWith('provider.')));
  }
  assert.deepEqual(await readdir(directory), []);
});

test('a saved remote Lifecycle endpoint requires explicit existing mode', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-implicit-remote-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, 'opensandbox.json');
  const saved = JSON.stringify({ schema: 1, endpoint: 'http://192.0.2.1/v1',
    management: 'existing', apiKey: 'remote-test-key' });
  await writeFile(filename, saved, { mode: 0o600 });
  for (const command of ['setup', 'doctor']) {
    const result = spawnSync(process.execPath, [cli, command], {
      encoding: 'utf8', timeout: 5_000,
      env: { HOME: directory, PATH: directory, ANYSWARM_CONFIG_DIR: directory },
    });
    assert.equal(result.status, 1, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.mode, 'local');
    assert.equal(report.lifecycleSource, 'saved');
    assert.match(report.checks.find(check => check.id === 'config.lifecycle')?.remedy, /--mode existing/);
    assert.ok(!report.checks.some(check => check.id.startsWith('provider.')));
    assert.doesNotMatch(result.stdout + result.stderr, /remote-test-key/);
    assert.equal(await readFile(filename, 'utf8'), saved);
  }
});

test('doctor reuses a saved managed connection and verifies its executor without starting resources', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-saved-local-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, 'opensandbox.json');
  const backend = join(directory, 'node_modules/@openai/codex');
  await mkdir(backend, { recursive: true });
  await writeFile(join(backend, 'package.json'), JSON.stringify({
    name: '@openai/codex', version: '0.173.0', bin: { codex: 'codex' },
  }));
  const entry = join(backend, 'codex');
  await writeFile(entry, '#!/bin/sh\nprintf "codex-cli 0.173.0\\n"\n', { mode: 0o700 });
  await writeFile(join(directory, 'docker'), `#!/bin/sh
case "$1" in
  context) printf '[{"Endpoints":{"docker":{"Host":"unix:///dev/null"}}}]';;
  info) printf '%s' '${nativeDockerInfo}';;
  network) printf '[]';;
  *) printf "unexpected docker mutation" > "${directory}/unexpected"; exit 1;;
esac
`, { mode: 0o700 });
  const methods: string[] = [];
  const server = createServer((request, response) => {
    methods.push(request.method!);
    response.writeHead(request.headers['open-sandbox-api-key'] === 'local-test-key' ? 200 : 401,
      { 'content-type': 'application/json' });
    response.end(JSON.stringify({ items: [], pagination: { totalItems: 0, hasNextPage: false } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address() as { port: number };
  const saved = JSON.stringify({ schema: 1, endpoint: `http://127.0.0.1:${port}/v1`,
    management: 'local', apiKey: 'local-test-key', localExecutor: { kind: 'codex', entry, version: '0.173.0' } });
  await writeFile(filename, saved, { mode: 0o600 });
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'doctor'], {
    timeout: 5_000, env: { HOME: directory, PATH: directory, ANYSWARM_CONFIG_DIR: directory },
  });
  const report = JSON.parse(stdout);
  assert.equal(report.mode, 'local');
  assert.equal(report.lifecycleSource, 'saved');
  assert.equal(report.infrastructure, 'preflight-passed');
  assert.deepEqual(report.configuration.executor, { id: 'codex', entry, version: '0.173.0' });
  assert.ok(methods.length > 0 && methods.every(method => method === 'GET'));
  assert.equal(await readFile(filename, 'utf8'), saved);
  await assert.rejects(readFile(join(directory, 'unexpected')), { code: 'ENOENT' });
  assert.doesNotMatch(stdout, /local-test-key/);

  const unselected = JSON.parse(saved);
  delete unselected.localExecutor;
  await writeFile(filename, JSON.stringify(unselected));
  for (const kind of ['pi', 'codex']) {
    await writeFile(join(directory, kind), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  }
  for (const configured of [undefined, 'codex']) {
    const { stdout: output } = await promisify(execFile)(process.execPath, [cli, 'doctor'], {
      timeout: 5_000, env: { HOME: directory, PATH: directory + ':' + backend,
        ANYSWARM_CONFIG_DIR: directory, ...(configured ? { ANYSWARM_EXECUTOR: configured } : {}) },
    });
    const autodetected = JSON.parse(output);
    assert.deepEqual(autodetected.configuration.executor, { id: 'codex', entry, version: '0.173.0' });
    assert.equal(autodetected.infrastructure, 'preflight-passed');
  }
  assert.equal(await readFile(filename, 'utf8'), JSON.stringify(unselected));
});

test('the default Subagents run lists the missing model endpoint before allocation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-missing-model-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, [cli, '--harness', 'subagents', '--prompt', 'Read README.md',
    '--output-dir', join(directory, 'runs')], {
    cwd: directory, encoding: 'utf8', timeout: 5_000, env: { HOME: directory, PATH: process.env.PATH },
  });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stdout, /INVALID_RUN_CONFIGURATION/);
  assert.match(result.stdout, /Set ANYSWARM_MODEL_URL/);
  assert.equal(JSON.parse(result.stdout).result.cleanup.status, 'complete');
});

test('macOS doctor explains how to start a Docker engine when the CLI has no daemon', {
  skip: process.platform !== 'darwin',
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-darwin-docker-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const endpoint = 'unix://' + join(directory, 'missing.sock');
  await writeFile(join(directory, 'docker'), `#!/bin/sh
[ "$*" = 'context inspect' ] || exit 2
printf '%s\\n' '${JSON.stringify([{ Endpoints: { docker: { Host: endpoint } } }])}'
`, { mode: 0o700 });
  const result = spawnSync(process.execPath, [cli, 'doctor'], {
    cwd: directory, encoding: 'utf8', timeout: 5_000,
    env: { ...process.env, ANYSWARM_LIFECYCLE_URL: '', ANYSWARM_CONFIG_DIR: directory,
      DOCKER_CONTEXT: 'default', PATH: directory + ':' + process.env.PATH },
  });
  assert.equal(result.status, 1, result.stderr);
  const diagnostic = JSON.parse(result.stdout).checks.find((item: { id: string }) => item.id === 'host.docker-engine');
  assert.equal(diagnostic?.ok, false);
  assert.match(diagnostic.remedy, /Install Docker Desktop for Mac.*open it.*wait for the engine to start|Docker Desktop is installed.*Open Docker Desktop/);
  assert.match(diagnostic.remedy, /If you already use another local Linux engine such as OrbStack, start that instead/);
  assert.match(diagnostic.remedy, /docker context show.*docker info/s);
});

test('the host bin and checkout entry advertise the same setup command', async () => {
  const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(manifest.bin, { anyswarm: 'dist/scripts/anyswarm.js' });
  const result = execFileSync(process.execPath, [cli, 'setup', '--help'], { encoding: 'utf8' });
  assert.equal(result.trim().split('\n')[0], 'Usage: anyswarm setup [--mode existing|local] [--endpoint <url>] [--public-url <url>] [--backend pi|codex] [--backend-path <executable>] [--backend-version <version>] [--config <module>]');
  assert.match(result, /prepare local OpenSandbox and reuse compatible local settings/);
  assert.match(result, /doctor --mode existing --smoke/);
  assert.equal(execFileSync(setup, ['--help'], { encoding: 'utf8' }), result);
});

test('setup rejects project options at both entry points', () => {
  const args = ['--template', 'subagents', '--dir', '/does-not-exist'];
  for (const [exe, run] of [[process.execPath, [cli, 'setup', ...args]], [setup, args]]) {
    const result = spawnSync(exe, run, { encoding: 'utf8' });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Usage: anyswarm setup/);
  }
});

test('bare anyswarm prints Quickstart without executing or writing a project', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-help-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const expected = execFileSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.match(expected, /Usage: anyswarm/);
  assert.match(expected, /Quickstart\n  anyswarm setup\n  anyswarm --harness subagents[^\n]+\n  anyswarm trace --root/);
  assert.doesNotMatch(expected, /anyswarm init/);

  const empty = spawnSync(process.execPath, [cli], { cwd: directory, encoding: 'utf8' });
  assert.equal(empty.status, 0, empty.stderr);
  assert.equal(empty.stdout, expected);
  assert.equal(empty.stderr, '');
  assert.deepEqual(await readdir(directory), []);

  const sideEffect = "require('node:fs').writeFileSync('executed', 'yes');";
  await writeFile(join(directory, 'config.js'), sideEffect);
  await writeFile(join(directory, 'main.js'), sideEffect);
  await mkdir(join(directory, '.anyswarm'));
  await writeFile(join(directory, '.anyswarm/installed.json'), '{}');
  const project = spawnSync(process.execPath, [cli], { cwd: directory, encoding: 'utf8' });
  assert.equal(project.status, 0, project.stderr);
  assert.equal(project.stdout, expected);
  assert.equal(project.stderr, '');
  const init = spawnSync(process.execPath, [cli, 'init', '--template', 'subagents', '--dir', 'new'], {
    cwd: directory, encoding: 'utf8',
  });
  assert.equal(init.status, 2, init.stderr);
  assert.deepEqual((await readdir(directory)).sort(), ['.anyswarm', 'config.js', 'main.js']);
});

test('anyswarm rejects an invalid argument before loading developer configuration', () => {
  const result = spawnSync(process.execPath, [cli, 'doctor', '--config', '/does-not-exist', '--unknown'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage: anyswarm doctor/);
});


test('doctor rejects invalid editable Runtime settings before infrastructure work', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-doctor-config-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const sandbox = {
    lifecycleBaseUrl: 'http://127.0.0.1:1/v1',
    isolation: { disk: { bytes: 64 * 1024 ** 2, inodes: 4096 } },
  };
  const settings = {
    sandbox, connection: { advertiseHost: '172.17.0.1' },
    models: { default: { provider: 'kimi_proxy', model: 'k3', upstream: { url: 'http://127.0.0.1:1/v1/responses', headers: {} } } },
  };
  const filename = join(directory, 'config.mjs');
  for (const changed of [
    { ...settings, connection: { advertiseHost: '127.0.0.1' } },
    { ...settings, sandbox: { ...sandbox, isolation: { disk: { bytes: 1, inodes: 4096 } } } },
  ]) {
    await writeFile(filename, 'export default ' + JSON.stringify({ image: 'unused', ...changed }));
    const result = spawnSync(process.execPath, [cli, 'doctor', '--config', filename, '--smoke'], { encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.ok(report.checks.some(check => check.id === 'config.runtime' && !check.ok), result.stdout);
    assert.equal(report.smoke, undefined);
    assert.deepEqual(report.timings, []);
  }
});

test('doctor classifies invalid active model routes before allocation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-doctor-model-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, 'config.mjs');
  await writeFile(filename, `export default {
    image: 'unused', model: 'default', childModel: 'child',
      sandbox: { lifecycleBaseUrl: 'http://127.0.0.1:1/v1', isolation: { disk: { bytes: 67108864, inodes: 4096 } } },
      connection: { advertiseHost: '172.17.0.1' },
      models: {
        default: { provider: 'kimi_proxy', model: 'k3', upstream: { url: 'https://example.com/v1/responses', headers: {} } },
        child: { provider: 'kimi_proxy', model: 'k3', upstream: { url: 'https://example.com/', headers: {} } },
      },
  }`);
  const result = spawnSync(process.execPath, [cli, 'doctor', '--config', filename], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.model.configuration, 'invalid');
  assert.ok(report.checks.some(check => check.id === 'config.models' && !check.ok));
  assert.deepEqual(report.timings, []);
});

test('doctor uses the shared lifecycle environment and requires an authenticated existing endpoint without Docker', async t => {
  const requests: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    requests.push(request.headers['open-sandbox-api-key'] as string | undefined);
    response.writeHead(requests.at(-1) === 'doctor-test-key' ? 200 : 401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ items: [], pagination: { page: 1, pageSize: 1, totalItems: 0, totalPages: 1, hasNextPage: false } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address() as { port: number };
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'doctor'], {
    env: { PATH: '/does-not-exist', ANYSWARM_LIFECYCLE_URL: `http://127.0.0.1:${address.port}/v1`,
      ANYSWARM_LIFECYCLE_TOKEN: 'doctor-test-key', ANYSWARM_RUNTIME_PUBLIC_URL: 'https://runtime.example.test:8443/private-route' },
  });
  const report = JSON.parse(stdout);
  assert.equal(report.infrastructure, 'preflight-passed');
  assert.equal(report.connection.callbackOrigin, 'https://runtime.example.test:8443');
  assert.ok(requests.includes(undefined));
  assert.ok(requests.includes('doctor-test-key'));
  assert.doesNotMatch(stdout, /doctor-test-key|private-route/);
});

test('doctor and Subagents agree on environment model protocols', async t => {
  const server = createServer((request, response) => {
    response.writeHead(request.headers['open-sandbox-api-key'] === 'test-lifecycle-key' ? 200 : 401,
      { 'content-type': 'application/json' });
    response.end(JSON.stringify({ items: [], pagination: { page: 1, pageSize: 1, totalItems: 0, totalPages: 1, hasNextPage: false } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address() as { port: number };
  const config = fileURLToPath(new URL('../use-cases/subagents/config.js', import.meta.url));
  for (const protocol of ['responses', 'chat-completions']) {
    const endpoint = protocol === 'responses' ? 'responses' : 'chat/completions';
    const env = {
      PATH: '/does-not-exist', ANYSWARM_EXECUTOR: 'pi', ANYSWARM_ADVERTISE_HOST: '172.17.0.1',
      ANYSWARM_LIFECYCLE_URL: `http://127.0.0.1:${port}/v1`, ANYSWARM_LIFECYCLE_TOKEN: 'test-lifecycle-key',
      ANYSWARM_SUBAGENTS_MODEL_URL: `https://model.example.test/v1/${endpoint}`,
      ANYSWARM_MODEL_PROTOCOL: protocol, ANYSWARM_SUBAGENTS_MODEL_PROTOCOL: 'invalid-scoped-value',
    };
    for (const args of [[], ['--config', config]]) {
      const { stdout } = await promisify(execFile)(process.execPath, [cli, 'doctor', '--mode', 'existing', ...args], { env });
      assert.deepEqual(JSON.parse(stdout).model, { configuration: 'complete', verification: 'not-verified' }, protocol);
    }
  }
});

test('local setup rejects old Linux rootless Docker before preparing images', { skip: process.platform !== 'linux' }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-setup-rootless-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const info = { ...JSON.parse(nativeDockerInfo), ServerVersion: '26.1.5', SecurityOptions: ['name=rootless'] };
  const dockerLog = join(directory, 'docker.log');
  await writeFile(join(directory, 'docker'), `#!/bin/sh
printf '%s\n' "$1" >> "${dockerLog}"
case "$1" in
  context) printf '[{"Endpoints":{"docker":{"Host":"unix:///dev/null"}}}]';;
  info) printf '%s' '${JSON.stringify(info)}';;
  network) printf '[]';;
  *) exit 1;;
esac
`, { mode: 0o700 });
  const result = spawnSync(process.execPath, [cli, 'setup', '--mode', 'local'], {
    encoding: 'utf8',
    env: { HOME: directory, PATH: `${directory}:${process.env.PATH}`,
      DOCKER_CONTEXT: 'test', ANYSWARM_WORKER_IMAGE: 'test-worker:local', ANYSWARM_ADVERTISE_HOST: '172.17.0.1' },
  });
  assert.equal(result.status, 1, result.stderr);
  const report = JSON.parse(result.stdout);
  const docker = report.checks.find(check => check.id === 'host.docker-engine');
  assert.equal(docker.ok, false);
  assert.match(docker.detail, /Rootless Docker Engine 26\.1\.5/);
  assert.match(docker.remedy, /29\.5/);
  assert.doesNotMatch(await readFile(dockerLog, 'utf8'), /^(image|pull|build|run)$/m);
});

test('doctor smoke preserves the rejected startup operation and its private evidence after cleanup', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-doctor-worker-denied-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let rejected = false;
  const lifecycle = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.headers['open-sandbox-api-key'] !== 'test-lifecycle-key') {
      response.writeHead(401).end('{}');
    } else if (request.method === 'POST') {
      rejected = true;
      response.writeHead(403).end(JSON.stringify({ message: 'private-provider-response' }));
    } else {
      response.end(JSON.stringify({ items: [], pagination: { page: 1, pageSize: 1, totalItems: 0, totalPages: 1, hasNextPage: false } }));
    }
  });
  lifecycle.listen(0, '127.0.0.1');
  await once(lifecycle, 'listening');
  t.after(() => lifecycle.close());
  const { port } = lifecycle.address() as { port: number };
  for (const executor of ['pi', 'codex']) {
    await t.test(executor, async () => {
      rejected = false;
      await promisify(execFile)(process.execPath, [cli, 'doctor', '--smoke'], {
        env: {
          HOME: directory, TMPDIR: directory, ANYSWARM_EXECUTOR: executor, ANYSWARM_LIFECYCLE_URL: `http://127.0.0.1:${port}/v1`,
          ANYSWARM_LIFECYCLE_TOKEN: 'test-lifecycle-key', ANYSWARM_ADVERTISE_HOST: '172.17.0.1', ANYSWARM_WORKER_IMAGE: 'test-worker:local',
        },
        timeout: 15_000,
      }).then(() => assert.fail('the smoke probe unexpectedly succeeded'), async error => {
        const { stdout, stderr, code } = error as { stdout: string; stderr: string; code: number };
        assert.equal(code, 1);
        assert.ok(rejected);
        const { smoke } = JSON.parse(stdout);
        const failure = smoke.checks.find(check => check.status === 'failed');
        assert.equal(failure.id, 'host-worker');
        assert.equal(failure.operation, 'spawn');
        assert.equal(failure.message, 'OpenSandbox create failed with HTTP 403');
        assert.equal(smoke.cleanup, 'complete');
        const evidence = await readFile(join(smoke.outputDir, 'evidence.jsonl'), 'utf8');
        assert.match(evidence, /OpenSandbox create failed with HTTP 403/);
        assert.doesNotMatch(stdout + stderr + evidence, /private-provider-response|test-lifecycle-key/);
      });
    });
  }
});

test('configured doctor preserves shell values while loading an adjacent environment', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-doctor-env-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const server = createServer((request, response) => {
    const ready = request.headers['open-sandbox-api-key'] === 'shell-test-key';
    response.writeHead(ready ? 200 : 403, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ items: [], pagination: { page: 1, pageSize: 1, totalItems: 0, totalPages: 1, hasNextPage: false } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address() as { port: number };
  await writeFile(join(directory, '.env'),
    `TEST_CONFIG_URL=http://127.0.0.1:${address.port}/v1\nANYSWARM_LIFECYCLE_TOKEN=file-test-credential\n`);
  const filename = join(directory, 'config.mjs');
  await writeFile(filename, `export default {
    image: 'unused', sandbox: { lifecycleBaseUrl: process.env.TEST_CONFIG_URL },
    connection: { advertiseHost: '172.17.0.1',
      bridge: { publicUrl: 'https://legacy-runtime.example.test/bridge-prefix' },
      modelGateway: { publicUrl: 'https://legacy-runtime.example.test/bridge-prefix' },
    },
  };`);
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'doctor', '--config', filename], {
    env: { PATH: '/does-not-exist', ANYSWARM_LIFECYCLE_URL: 'http://127.0.0.1:1/v1', ANYSWARM_LIFECYCLE_TOKEN: 'shell-test-key' },
  });
  const report = JSON.parse(stdout);
  assert.equal(report.mode, 'existing');
  assert.equal(report.infrastructure, 'preflight-passed');
  assert.equal(report.lifecycleSource, 'config');
  assert.equal(report.connection.callbackOrigin, 'https://legacy-runtime.example.test');
  assert.doesNotMatch(stdout, /shell-test-key|file-test-credential|bridge-prefix/);
});

test('local setup preserves a port conflict without sending it a lifecycle key', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-setup-port-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'docker'), `#!/bin/sh
case "$1" in
  context) printf '[{"Endpoints":{"docker":{"Host":"unix:///dev/null"}}}]';;
  info) printf '%s' '${nativeDockerInfo}';;
  network) printf '[]';;
  container) echo 'No such container' >&2; exit 1;;
  image)
    if [ "$3" = -- ]; then
      printf '[{"Id":"sha256:1111111111111111111111111111111111111111111111111111111111111111","Os":"linux","Architecture":"${nativeImageArch}","Config":{"Labels":{"org.anyswarm.opensandbox.worker-protocol":"anyswarm-core-v2","org.anyswarm.opensandbox.file-protocol":"file-tree-v1","org.anyswarm.opensandbox.pi-version":"1.3.0"}}}]'
      exit 0
    fi
    exit 1;;
  *) exit 1;;
esac
`, { mode: 0o700 });
  let requests = 0;
  const occupant = createServer((_request, response) => { requests++; response.end('still running'); });
  occupant.listen(0, '127.0.0.1');
  await once(occupant, 'listening');
  t.after(() => occupant.close());
  const address = occupant.address() as { port: number };
  const url = `http://127.0.0.1:${address.port}`;
  await assert.rejects(promisify(execFile)(process.execPath, [cli, 'setup', '--mode', 'local'], {
    env: { ...process.env, PATH: `${directory}:${process.env.PATH}`,
      DOCKER_CONTEXT: 'test', ANYSWARM_WORKER_IMAGE: 'test-worker:local', ANYSWARM_LIFECYCLE_URL: `${url}/v1`, ANYSWARM_LIFECYCLE_TOKEN: 'local-test-credential' },
  }), error => {
    const { stdout, code } = error as { stdout: string; code: number };
    assert.equal(code, 1);
    const report = JSON.parse(stdout);
    assert.match(report.checks.find(check => !check.ok).detail, /port .* is already occupied/);
    assert.equal(report.smoke, undefined);
    assert.doesNotMatch(stdout, /local-test-credential/);
    return true;
  });
  assert.equal(requests, 0);
  assert.equal(await (await fetch(url)).text(), 'still running');
});

test('local setup names the OpenSandbox dependency that Docker cannot pull', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-setup-pull-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'docker'), `#!/bin/sh
case "$1" in
  context) printf '[{"Endpoints":{"docker":{"Host":"unix:///dev/null"}}}]';;
  info) printf '%s' '${nativeDockerInfo}';;
  network) printf '[]';;
  container) echo 'No such container' >&2; exit 1;;
  image)
    if [ "$3" = -- ]; then
      printf '[{"Id":"sha256:1111111111111111111111111111111111111111111111111111111111111111","Os":"linux","Architecture":"${nativeImageArch}","Config":{"Labels":{"org.anyswarm.opensandbox.worker-protocol":"anyswarm-core-v2","org.anyswarm.opensandbox.file-protocol":"file-tree-v1","org.anyswarm.opensandbox.pi-version":"1.3.0"}}}]'
      exit 0
    fi
    exit 1;;
  pull) echo 'registry response containing a private token' >&2; exit 1;;
  ps) exit 0;;
  *) exit 1;;
esac
`, { mode: 0o700 });
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address() as { port: number };
  await new Promise<void>(resolve => listener.close(() => resolve()));
  await assert.rejects(promisify(execFile)(process.execPath, [cli, 'setup', '--mode', 'local'], {
    env: { PATH: `${directory}:${process.env.PATH}`, HOME: directory, DOCKER_CONTEXT: 'test', ANYSWARM_WORKER_IMAGE: 'test-worker:local',
      ANYSWARM_LIFECYCLE_URL: `http://127.0.0.1:${port}/v1`, ANYSWARM_LIFECYCLE_TOKEN: 'local-test-credential' },
  }), error => {
    const { stdout, stderr, code } = error as { stdout: string; stderr: string; code: number };
    assert.equal(code, 1);
    const report = JSON.parse(stdout);
    const failed = report.checks.find(check => !check.ok);
    assert.match(failed.detail, /OpenSandbox Execd image/);
    assert.match(failed.remedy, /docker pull opensandbox\/execd:release-1\.2\.1@sha256:[a-f0-9]{64}/);
    assert.equal(report.providerCleanup.status, 'complete');
    assert.doesNotMatch(stdout + stderr, /private token|local-test-credential/);
    return true;
  });
});

test('local setup diagnoses explicitly selected Worker pulls and skips official registry pulls', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-setup-worker-build-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const commands = join(directory, 'docker-commands');
  await writeFile(join(directory, 'docker'), `#!/bin/sh
printf '%s\\n' "$1" >> "$TEST_DOCKER_COMMANDS"
case "$1" in
  context) printf '[{"Endpoints":{"docker":{"Host":"unix:///dev/null"}}}]';;
  info) printf '%s' '${nativeDockerInfo}';;
  network) printf '[]';;
  container) printf '[{"Id":"provider","Image":"server","State":{"Running":true},"Config":{"Labels":{"org.anyswarm.setup.profile":"anyswarm-local-linux-sdk-v3"}}}]';;
  image)
    if [ "$3" != -- ]; then printf 'execd'; exit 0; fi
    if [ "$TEST_STALE_WORKER" = 1 ]; then
      printf '[{"Id":"sha256:1111111111111111111111111111111111111111111111111111111111111111","Os":"linux","Architecture":"${nativeImageArch}","Config":{"Labels":{"org.anyswarm.opensandbox.worker-protocol":"anyswarm-core-v1"}}}]'
      exit 0
    fi
    echo 'No such image' >&2; exit 1;;
  pull) printf '%s\n' "$TEST_REGISTRY_ERROR confidential-message" >&2; exit 1;;
  *) exit 1;;
esac
`, { mode: 0o700 });
  const server = createServer((request, response) => {
    response.writeHead(request.headers['open-sandbox-api-key'] === 'local-test-key' ? 200 : 403,
      { 'content-type': 'application/json' });
    response.end(JSON.stringify({ items: [], pagination: { page: 1, pageSize: 1, totalItems: 0, totalPages: 1, hasNextPage: false } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address() as { port: number };
  const explicit = 'registry.example.test/owner/worker:example';
  const cases = [
    { name: 'legacy official image', action: undefined, detail: /no longer fetched/ },
    { name: 'missing manifest', action: 'pull', registryError: 'manifest unknown', detail: /no matching manifest/ },
    { name: 'denied access', action: 'pull', registryError: 'authentication required', detail: /denied access/ },
    { name: 'network failure', action: 'pull', registryError: 'dial tcp: connection refused', detail: /connection failed/ },
  ];
  for (const { name, action, registryError, detail } of cases) {
    await t.test(name, async () => {
      await writeFile(commands, '');
      await assert.rejects(promisify(execFile)(process.execPath, [cli, 'setup', '--mode', 'local'], {
        env: { PATH: `${directory}:${process.env.PATH}`, HOME: directory, DOCKER_CONTEXT: 'test',
          TEST_DOCKER_COMMANDS: commands, TEST_REGISTRY_ERROR: registryError,
          ANYSWARM_WORKER_IMAGE: registryError ? explicit : 'ghcr.io/luna-shi/anyswarm-worker:0.4.0',
          ANYSWARM_LIFECYCLE_URL: `http://127.0.0.1:${port}/v1`, ANYSWARM_LIFECYCLE_TOKEN: 'local-test-key' },
      }), error => {
        const { stdout, stderr, code } = error as { stdout: string; stderr: string; code: number };
        assert.equal(code, 1);
        const failed = JSON.parse(stdout).checks.find(check => !check.ok);
        assert.equal(failed.id, action ? `worker-${action}` : 'worker-image');
        if (detail) {
          assert.match(failed.detail, detail);
          if (action) assert.ok(failed.detail.includes(explicit));
          assert.doesNotMatch(stdout + stderr, /confidential-message/);
        }
        return true;
      });
      const dockerCommands = (await readFile(commands, 'utf8')).trim().split('\n');
      assert.deepEqual(dockerCommands.filter(command => ['build', 'pull'].includes(command)), action ? [action] : []);
    });
  }
});

test('local setup distinguishes the Worker build deadline from a Docker build error', {
  skip: process.platform !== 'linux',
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-worker-deadline-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const piDirectory = join(directory, 'node_modules', '@earendil-works', 'pi-coding-agent');
  const pi = join(piDirectory, 'pi');
  await mkdir(piDirectory, { recursive: true });
  await writeFile(join(piDirectory, 'package.json'), JSON.stringify({
    name: '@earendil-works/pi-coding-agent', version: '1.8.0', bin: { pi: 'pi' },
  }));
  await writeFile(pi, '#!/bin/sh\necho 1.8.0\n', { mode: 0o700 });
  await writeFile(join(directory, 'docker'), `#!/bin/sh
case "$1" in
  context) printf '[{"Endpoints":{"docker":{"Host":"unix:///dev/null"}}}]';;
  info)
    case "$3" in
      '{{json .}}') printf '%s' '${nativeDockerInfo}';;
      *) printf 'linux/${process.arch === 'x64' ? 'x86_64' : 'aarch64'}';;
    esac;;
  network) printf '[]';;
  image) echo 'No such image' >&2; exit 1;;
  build)
    if [ "$TEST_BUILD_RESULT" = timeout ]; then exec node -e 'setTimeout(() => process.exit(1), 1_000)'; fi
    echo 'ERROR: failed to solve: apt package unavailable' >&2; exit 1;;
  *) exit 1;;
esac
`, { mode: 0o700 });
  const clock = join(directory, 'clock.mjs');
  await writeFile(clock, `const timeout = AbortSignal.timeout.bind(AbortSignal);
AbortSignal.timeout = ms => timeout(ms === 1_800_000 ? 25 : ms);
`);
  for (const [name, detail] of [
    ['timeout', /timed out after 30 minutes.*Rerun anyswarm setup/],
    ['failure', /Docker could not build.*apt package unavailable/],
  ] as const) {
    await t.test(name, async () => {
      const args = ['--import', clock, cli, 'setup', '--backend', 'pi', '--backend-path', pi];
      await assert.rejects(promisify(execFile)(process.execPath, args, {
        env: { PATH: `${directory}:${process.env.PATH}`, HOME: directory, DOCKER_CONTEXT: 'test',
          ANYSWARM_CONFIG_DIR: directory, TEST_BUILD_RESULT: name },
        timeout: 10_000,
      }), error => {
        const { stdout, code } = error as { stdout: string; code: number };
        assert.equal(code, 1);
        const report = JSON.parse(stdout);
        assert.equal(report.interrupted, false);
        const failed = report.checks.find(check => !check.ok);
        assert.equal(failed.id, 'worker-prepare');
        assert.match(failed.detail, detail);
        return true;
      });
    });
  }
});

test('existing setup saves a reusable private connection without Docker or allocating a Sandbox', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-existing-connection-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const methods: string[] = [];
  const server = createServer((request, response) => {
    methods.push(request.method!);
    response.writeHead(request.headers['open-sandbox-api-key'] === 'saved-test-key' ? 200 : 401,
      { 'content-type': 'application/json' });
    response.end(JSON.stringify({ items: [], pagination: { page: 1, pageSize: 1, totalItems: 0, totalPages: 1, hasNextPage: false } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address() as { port: number };
  const environment = { PATH: '/unavailable', HOME: directory, OPEN_SANDBOX_API_KEY: 'saved-test-key' };
  const { stdout } = await promisify(execFile)(process.execPath, [
    cli, 'setup', '--mode', 'existing', '--endpoint', `http://127.0.0.1:${port}`,
    '--public-url', 'https://runtime.example.test/team',
  ], { env: environment });
  const report = JSON.parse(stdout);
  assert.equal(report.ok, true);
  assert.equal(report.smoke, undefined);
  assert.ok(methods.every(method => method === 'GET'));
  assert.doesNotMatch(stdout, /saved-test-key/);
  const filename = join(directory, '.config/anyswarm/opensandbox.json');
  const saved = JSON.parse(await readFile(filename, 'utf8'));
  assert.equal(saved.endpoint, `http://127.0.0.1:${port}/v1`);
  assert.equal(saved.publicUrl, 'https://runtime.example.test/team');
  const { stat } = await import('node:fs/promises');
  assert.equal((await stat(filename)).mode & 0o777, 0o600);
  const doctor = await promisify(execFile)(process.execPath, [cli, 'doctor', '--mode', 'existing'], {
    env: { PATH: '/unavailable', HOME: directory },
  });
  assert.equal(JSON.parse(doctor.stdout).lifecycleSource, 'saved');
  assert.equal(JSON.parse(doctor.stdout).ok, true);
});

test('macOS doctor verifies the saved callback and rejects a foreign Worker before allocating', {
  skip: process.platform !== 'darwin',
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-mac-doctor-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = join(directory, 'opensandbox.json');
  const probeLog = join(directory, 'callback-probe');
  await writeFile(join(directory, 'docker'), `#!/bin/sh
case "$1" in
  context) printf '[{"Endpoints":{"docker":{"Host":"unix:///dev/null"}}}]';;
  info) printf '%s' '${nativeDockerInfo}';;
  image)
    printf '[{"Id":"sha256:1111111111111111111111111111111111111111111111111111111111111111","Os":"linux","Architecture":"%s","Config":{"Labels":{"org.anyswarm.opensandbox.worker-protocol":"anyswarm-core-v2","org.anyswarm.opensandbox.file-protocol":"file-tree-v1","org.anyswarm.opensandbox.pi-version":"1.7.0"}}}]' "$TEST_IMAGE_ARCH";;
  run) printf 'discovery\n' >> "$TEST_CALLBACK_LOG"; printf '192.0.2.12 STREAM\n';;
  *) exit 1;;
esac
`, { mode: 0o700 });
  let allocations = 0;
  const server = createServer((request, response) => {
    const ok = request.headers['open-sandbox-api-key'] === 'test-key';
    if (request.method === 'POST') allocations++;
    response.writeHead(ok && request.method === 'GET' ? 200 : 403, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ items: [], pagination: { totalItems: 0, hasNextPage: false } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address() as { port: number };
  const endpoint = `http://127.0.0.1:${port}/v1`;
  const run = promisify(execFile);
  for (const scenario of ['foreign', 'stale', 'explicit'] as const) {
    await t.test(scenario, async () => {
      const saved = { schema: 1, endpoint, apiKey: 'test-key', management: 'local',
        image: 'test-worker:local', advertiseHost: '192.0.2.11',
        ...(scenario === 'stale' ? { advertiseHostDiscovery: 'docker-network' } : {}) };
      await writeFile(config, JSON.stringify(saved), { mode: 0o600 });
      await writeFile(probeLog, '');
      const before = allocations;
      const { stdout } = await run(process.execPath, [cli, 'doctor', '--smoke'], {
        env: { PATH: `${directory}:${process.env.PATH}`, HOME: directory, ANYSWARM_CONFIG_DIR: directory,
          DOCKER_CONTEXT: 'test', TEST_CALLBACK_LOG: probeLog,
          TEST_IMAGE_ARCH: scenario === 'foreign' ? (nativeImageArch === 'arm64' ? 'amd64' : 'arm64') : nativeImageArch },
      }).then(() => assert.fail('probe should fail safely'), error => error as { stdout: string });
      const result = JSON.parse(stdout);
      assert.equal(result.connection.advertiseHost, saved.advertiseHost);
      assert.equal(await readFile(config, 'utf8'), JSON.stringify(saved));
      assert.equal(await readFile(probeLog, 'utf8'), scenario === 'stale' ? 'discovery\n' : '');
      if (scenario === 'explicit') {
        assert.equal(allocations, before + 1);
        assert.equal(result.smoke.checks.find(check => check.status === 'failed').id, 'host-worker');
      } else {
        assert.equal(allocations, before);
        assert.equal(result.checks.find(check => !check.ok).id, scenario === 'foreign' ? 'worker-platform' : 'config.callback');
      }
    });
  }
});
