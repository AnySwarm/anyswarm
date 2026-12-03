import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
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
const installer = fileURLToPath(new URL('../../website/public/install.sh', import.meta.url));
const nativeDockerInfo = JSON.stringify({ OSType: 'linux', Architecture: process.arch === 'x64' ? 'x86_64' : 'aarch64', SecurityOptions: [] });
const nativeImageArch = process.arch === 'x64' ? 'amd64' : 'arm64';

test('the homepage install command and both Quickstarts install the CLI globally with npm', async t => {
  const website = new URL('../../website/src/components/InstallBar.astro', import.meta.url);
  const source = await readFile(website, 'utf8').catch(() => null);
  if (!source) return t.skip('The website is outside the installed package.');
  const command = source.match(/^  npm: (['`])(.+)\1,$/m)?.[2];
  assert.equal(command, 'npm install -g @anyswarm/core');
  assert.match(source, /docHref\(lang, 'reference\/api'\)/);
  for (const locale of ['en', 'zh']) {
    const guide = await readFile(new URL(`../../docs/${locale}/quickstart.md`, import.meta.url), 'utf8');
    assert.ok(guide.split('\n').includes(command), `${locale} Quickstart`);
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
  for (const cli of ['anys', 'anyswarm']) {
    assert.equal(await realpath(join(project, 'node_modules/.bin', cli)),
      await realpath(join(project, 'node_modules/@anyswarm/core/dist/scripts/anyswarm.js')));
    assert.equal(await realpath(join(prefix, 'bin', cli)),
      await realpath(join(prefix, 'lib/node_modules/@anyswarm/core/dist/scripts/anyswarm.js')));
    const { stdout: local } = await run('npm', ['exec', '--', cli, '--version'], { cwd: project, env });
    const { stdout: global } = await run(cli, ['--version'], { cwd: directory, env });
    assert.equal(local.trim(), manifest.version);
    assert.equal(global.trim(), manifest.version);
  }
  await run(process.execPath, ['--input-type=module', '-e',
    "import {createSandbox} from '@anyswarm/core'; if (typeof createSandbox !== 'function') process.exit(1)"], { cwd: project, env });
  if (process.env.ANYSWARM_TEST_NPM_AUDIT === '1') {
    const { stdout } = await run('npm', ['audit', '--omit=dev', '--registry', 'https://registry.npmjs.org'], { cwd: project, env });
    t.diagnostic(stdout.trim());
  }
});

test('the homepage install command reports 404 without executing the response', async t => {
  const website = new URL('../../website/src/components/InstallBar.astro', import.meta.url);
  const source = await readFile(website, 'utf8').catch(() => null);
  if (!source) return t.skip('The website is outside the installed package.');
  const command = source.match(/^  curl: (['`])(.+)\1,$/m)?.[2];
  assert.ok(command);
  for (const locale of ['en', 'zh']) {
    const guide = await readFile(new URL(`../../docs/${locale}/quickstart.md`, import.meta.url), 'utf8');
    assert.ok(guide.includes(command));
  }
  const server = createServer((request, response) => {
    assert.equal(request.url, '/install.sh');
    response.writeHead(404).end('printf "404 body executed"');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address() as { port: number };
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-download-404-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const localCommand = command.replace(
    'https://anyswarm.github.io/anyswarm/install.sh', `http://127.0.0.1:${port}/install.sh`,
  );
  const options = { env: { ...process.env, TMPDIR: directory }, timeout: 5_000 };
  const run = promisify(execFile);
  const result = await run('/bin/sh', ['-c', localCommand], options);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /404/);
  await assert.rejects(run('bash', ['-o', 'pipefail', '-c', localCommand], options), error => {
    const { code, stdout, stderr } = error as { code: number; stdout: string; stderr: string };
    assert.equal(code, 22);
    assert.equal(stdout, '');
    assert.match(stderr, /404/);
    return true;
  });
  assert.deepEqual(await readdir(directory), []);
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
  assert.match(diagnostic.remedy, /Install Docker Desktop for Mac.*open it.*wait for the engine to start/);
  assert.match(diagnostic.remedy, /If you already use another local Linux engine such as OrbStack, start that instead/);
  assert.match(diagnostic.remedy, /docker context show.*docker info/s);
});

test('the public installer rejects an old Node before calling npm', async t => {
  if (!await readFile(installer).catch(() => false)) return t.skip('The website is outside the installed package.');
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-install-node-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  await writeFile(join(directory, 'npm'), '#!/bin/sh\necho "npm was called"\n', { mode: 0o700 });
  const result = spawnSync('/bin/sh', [installer], { env: { PATH: directory }, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Node\.js 22\.19/);
  assert.doesNotMatch(result.stdout, /npm was called/);
});

test('the public installer rejects a release whose archive does not match its checksum', async t => {
  if (!await readFile(installer).catch(() => false)) return t.skip('The website is outside the installed package.');
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-install-checksum-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'curl'), `#!/bin/sh
case "$*" in
  */releases/latest) echo '{"tag_name":"v0.5.0"}' ;;
  */SHA256SUMS) echo '${'0'.repeat(64)}  luna-shi-anyswarm-0.5.0.tgz' ;;
  */luna-shi-anyswarm-0.5.0.tgz) echo 'unexpected archive bytes' ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
  const prefix = join(directory, 'prefix');
  const result = spawnSync('/bin/sh', [installer], { encoding: 'utf8', timeout: 5_000,
    env: { ...process.env, PATH: directory + ':' + process.env.PATH, npm_config_prefix: prefix,
      TMPDIR: directory, NODE_DISABLE_COMPILE_CACHE: '1' } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SHA-256 does not match the release checksum/);
  assert.deepEqual(await readdir(directory), ['curl']);
});

test('the installed CLI updates in place and preserves the entry after failed verification', { timeout: 60_000 }, async t => {
  if (!await readFile(installer).catch(() => false)) return t.skip('The website is outside the installed package.');
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'anyswarm-managed-update-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { archive } = await preparePackageArchive(directory);
  const run = promisify(execFile);
  const prefix = join(directory, "team's tools");
  const { stdout: npmCache } = await run('npm', ['config', 'get', 'cache']);
  await writeFile(join(directory, 'sha256sum'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const environment = { ...process.env, HOME: directory, npm_config_prefix: prefix,
    PATH: directory + ':' + process.env.PATH, npm_config_cache: npmCache.trim(), npm_config_offline: 'true' };
  const result = await run('/bin/sh', [installer, '--archive', archive], { cwd: directory, env: environment });
  const entry = join(prefix, 'bin', 'anyswarm');
  assert.match(result.stdout, /Archive SHA-256: [a-f0-9]{64}/);
  assert.match(result.stdout, /\/node_modules\/@anyswarm\/core\n/);
  const pathCommand = result.stderr.split('\n').find(line => line.trim().startsWith('export PATH='));
  assert.ok(pathCommand);
  const shell = spawnSync('/bin/sh', ['-c', pathCommand + '\nprintf "%s" "$PATH"'], { env: environment, encoding: 'utf8' });
  assert.equal(shell.status, 0, shell.stderr);
  assert.equal(shell.stdout, join(prefix, 'bin') + ':' + environment.PATH);

  const alias = join(prefix, 'bin', 'anys');
  assert.equal(await realpath(alias), await realpath(entry));
  assert.equal((await run(alias, ['--version'], { env: environment })).stdout, (await run(entry, ['--version'], { env: environment })).stdout);
  const prior = await realpath(entry);
  const priorVersion = (await run(entry, ['--version'], { env: environment })).stdout.trim();
  const tryUpdate = async (path: string, digest: string, detail: RegExp) => {
    await assert.rejects(run(entry, ['update', '--archive', path, '--sha256', digest], { env: environment }), error => {
      const { stdout, code } = error as { stdout: string; code: number };
      assert.equal(code, 1);
      const report = JSON.parse(stdout);
      assert.equal(report.result, 'preserved');
      assert.match(report.detail, detail);
      return true;
    });
    assert.equal(await realpath(entry), prior);
    assert.equal((await run(entry, ['--version'], { env: environment })).stdout.trim(), priorVersion);
  };
  await tryUpdate(archive, '0'.repeat(64), /SHA-256/);

  const next = join(directory, 'next');
  await mkdir(join(next, 'dist/scripts'), { recursive: true });
  await writeFile(join(next, 'package.json'), JSON.stringify({ name: '@anyswarm/core', version: '98.0.1',
    bin: { anyswarm: 'dist/scripts/anyswarm.js', swarm: 'dist/scripts/swarm.js' } }));
  const script = join(next, 'dist/scripts/anyswarm.js');
  await writeFile(join(next, 'dist/scripts/swarm.js'), '#!/usr/bin/env node\n');
  await writeFile(script, '#!/usr/bin/env node\nconsole.log("98.0.0");\n');
  const pack = async () => {
    const destination = await mkdtemp(join(directory, 'archive-'));
    const { stdout } = await run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', destination], { cwd: next });
    const path = join(destination, JSON.parse(stdout)[0].filename);
    return { path, digest: createHash('sha256').update(await readFile(path)).digest('hex') };
  };
  const broken = await pack();
  await tryUpdate(broken.path, broken.digest, /did not report the package version/);

  await writeFile(script, '#!/usr/bin/env node\nconsole.log("98.0.1");\n');
  const candidate = await pack();
  const elsewhere = join(directory, 'other-bin');
  await mkdir(elsewhere);
  await writeFile(join(elsewhere, 'anyswarm'), '#!/bin/sh\necho other-installation\n', { mode: 0o700 });
  const { stdout } = await run(entry, ['update', '--archive', candidate.path, '--sha256', candidate.digest], {
    env: { ...environment, PATH: elsewhere + ':' + environment.PATH },
  });
  const report = JSON.parse(stdout);
  assert.equal(report.result, 'updated');
  assert.equal(await realpath(alias), await realpath(entry));
  assert.equal(report.after, '98.0.1');
  assert.equal(report.path, entry);
  assert.notEqual(await realpath(entry), prior);
  assert.equal((await run(entry, ['--version'])).stdout.trim(), '98.0.1');
  assert.equal((await run(join(elsewhere, 'anyswarm'), ['--version'])).stdout.trim(), 'other-installation');
  assert.equal((await run(prior, ['--version'])).stdout.trim(), priorVersion);

  const npmPrefix = join(directory, 'npm-global');
  await run('npm', ['install', '--global', '--prefix', npmPrefix, '--ignore-scripts', '--no-audit', '--no-fund', archive], { env: environment });
  const npmEntry = join(npmPrefix, 'bin', 'anyswarm');
  const npmPrior = await realpath(npmEntry);
  assert.equal((await run(npmEntry, ['--version'])).stdout.trim(), priorVersion);

  await writeFile(script, [
    '#!/usr/bin/env node',
    'if (process.argv[1].includes("/npm-global/bin/")) process.exit(3);',
    'console.log("98.0.1");',
    '',
  ].join('\n'));
  const brokenAtGlobalEntry = await pack();
  let refused;
  await assert.rejects(run(npmEntry, ['update', '--archive', brokenAtGlobalEntry.path, '--sha256', brokenAtGlobalEntry.digest], {
    env: environment,
  }), error => {
    const { stdout, code } = error as { stdout: string; code: number };
    assert.equal(code, 1);
    refused = JSON.parse(stdout);
    return true;
  });
  assert.equal((await run(npmEntry, ['--version'])).stdout.trim(), priorVersion);
  assert.equal(await realpath(npmEntry), npmPrior);
  assert.ok(refused);
  assert.equal(refused.result, 'preserved');
  assert.equal(refused.source, 'npm global');
  assert.equal(refused.path, npmEntry);
  assert.ok(refused.detail.includes(`npm install -g --prefix '${npmPrefix}' @anyswarm/core@latest`));

  await run('/bin/sh', [installer, '--archive', archive], {
    env: { ...environment, npm_config_prefix: npmPrefix },
  });
  assert.notEqual(await realpath(npmEntry), npmPrior);
  assert.equal((await run(npmEntry, ['--version'])).stdout.trim(), priorVersion);
  const migrated = await run(npmEntry, ['update', '--archive', candidate.path, '--sha256', candidate.digest], { env: environment });
  assert.equal(JSON.parse(migrated.stdout).result, 'updated');
  assert.equal((await run(npmEntry, ['--version'])).stdout.trim(), '98.0.1');
  assert.equal((await run(npmPrior, ['--version'])).stdout.trim(), priorVersion);
  assert.equal((await run(prior, ['--version'])).stdout.trim(), priorVersion);

  const legacyPrefix = join(directory, 'legacy-npm-global');
  const legacyPackage = '@luna-shi/anyswarm';
  const legacyBin = join(legacyPrefix, 'lib', 'node_modules', legacyPackage, 'dist', 'scripts');
  const legacyEntry = join(legacyPrefix, 'bin', 'anyswarm');
  await mkdir(legacyBin, { recursive: true });
  await mkdir(join(legacyPrefix, 'bin'));
  for (const bin of ['anyswarm', 'swarm']) {
    await writeFile(join(legacyBin, `${bin}.js`), '#!/bin/sh\necho 0.4.0\n', { mode: 0o700 });
    await symlink(`../lib/node_modules/${legacyPackage}/dist/scripts/${bin}.js`, join(legacyPrefix, 'bin', bin));
  }
  assert.equal((await run(legacyEntry, ['--version'])).stdout.trim(), '0.4.0');
  await run('/bin/sh', [installer, '--archive', archive], {
    env: { ...environment, npm_config_prefix: legacyPrefix },
  });
  assert.equal((await run(legacyEntry, ['--version'])).stdout.trim(), priorVersion);
  assert.match(await realpath(legacyEntry), /\/node_modules\/@anyswarm\/core\/dist\/scripts\/anyswarm\.js$/);
  assert.equal((await run(join(legacyBin, 'anyswarm.js'), ['--version'])).stdout.trim(), '0.4.0');
});

const rollbackArchive = process.env.ANYSWARM_TEST_ROLLBACK_ARCHIVE;
test('both managed rollback paths retain the aliases on the published v0.5.0 archive', {
  skip: !rollbackArchive && 'Requires the published v0.5.0 GitHub archive',
  timeout: 90_000,
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-published-rollback-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { archive } = await preparePackageArchive(directory);
  const digest = '566fa05a3190486a65fb680d566275b1873537f94c9e6d697629383847a45fc9';
  assert.equal(createHash('sha256').update(await readFile(rollbackArchive!)).digest('hex'), digest);
  const run = promisify(execFile);
  for (const route of ['update', 'installer']) {
    await t.test(route, async () => {
      const prefix = join(directory, route);
      const env = { ...process.env, npm_config_prefix: prefix };
      const entry = join(prefix, 'bin/anyswarm');
      const alias = join(prefix, 'bin/anys');
      const install = (path: string) => run('/bin/sh', [installer, '--archive', path], { cwd: directory, env });
      await install(archive);
      const original = await realpath(entry);
      assert.equal(await realpath(alias), original);
      // Exercise prefixes whose short link still uses the previous managed layout.
      await rm(alias);
      await symlink('../lib/anyswarm/current/node_modules/.bin/anys', alias);
      if (route === 'update') {
        const { stdout } = await run(alias, ['update', '--archive', rollbackArchive!, '--sha256', digest], { cwd: directory, env });
        const report = JSON.parse(stdout);
        assert.equal(report.result, 'updated');
        assert.equal(report.sha256, digest);
      } else {
        await install(rollbackArchive!);
      }
      const active = await realpath(entry);
      assert.notEqual(active, original);
      assert.equal(await realpath(alias), active);
      for (const bin of [entry, alias]) {
        assert.equal((await run(bin, ['--version'], { cwd: directory, env })).stdout.trim(), '0.5.0');
        assert.match((await run(bin, ['--help'], { cwd: directory, env })).stdout, /Usage: anyswarm/);
      }
      const activation = JSON.parse(await readFile(join(prefix, 'lib/anyswarm/current/install.json'), 'utf8'));
      assert.equal(activation.sha256, digest);
    });
  }
});

test('the host bin and checkout entry advertise the same setup command', async () => {
  const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.bin.anyswarm, 'dist/scripts/anyswarm.js');
  assert.equal(manifest.bin.anys, 'dist/scripts/anyswarm.js');
  assert.equal(manifest.bin.swarm, 'dist/scripts/swarm.js');
  const result = execFileSync(process.execPath, [cli, 'setup', '--help'], { encoding: 'utf8' });
  assert.equal(result.trim().split('\n')[0], 'Usage: anyswarm setup [--mode existing|local] [--endpoint <url>] [--public-url <url>] [--backend pi|codex] [--backend-path <executable>] [--backend-version <version>] [--config <module>]');
  assert.match(result, /reuse a saved managed local service/);
  assert.match(result, /doctor --smoke/);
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

test('bare anyswarm rejects noninteractive input without executing or writing a project', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-help-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const expected = execFileSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.match(expected, /Usage: anyswarm/);
  assert.doesNotMatch(expected, /anyswarm init/);

  const empty = spawnSync(process.execPath, [cli], { cwd: directory, encoding: 'utf8' });
  assert.equal(empty.status, 2, empty.stderr);
  assert.equal(empty.stdout, '');
  assert.match(empty.stderr, /needs an interactive terminal/);
  assert.deepEqual(await readdir(directory), []);

  const sideEffect = "require('node:fs').writeFileSync('executed', 'yes');";
  await writeFile(join(directory, 'config.js'), sideEffect);
  await writeFile(join(directory, 'main.js'), sideEffect);
  await mkdir(join(directory, '.anyswarm'));
  await writeFile(join(directory, '.anyswarm/installed.json'), '{}');
  const project = spawnSync(process.execPath, [cli], { cwd: directory, encoding: 'utf8' });
  assert.equal(project.status, 2, project.stderr);
  assert.equal(project.stdout, '');
  assert.match(project.stderr, /needs an interactive terminal/);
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
  const doctor = await promisify(execFile)(process.execPath, [cli, 'doctor'], {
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
