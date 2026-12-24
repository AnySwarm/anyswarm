import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, matchesGlob, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { preparePackageArchive } from './fixtures/notes-installed-package.js';

const execute = promisify(execFile);

test('release archive bytes are independent of checkout and packaging umasks', {
  skip: process.platform !== 'linux', timeout: 60_000,
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-release-modes-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const checkout = resolve(import.meta.dirname, '../..');
  const { stdout: filename } = await execute('npm', ['pack', '--silent', '--ignore-scripts', '--pack-destination', directory], {
    cwd: checkout, timeout: 25_000,
  });
  await execute('sh', ['-c', 'umask 077; exec tar --no-same-permissions -xzf "$1" -C "$2"',
    'unpack', join(directory, filename.trim()), directory], { timeout: 10_000 });
  const restricted = join(directory, 'package');
  assert.equal((await stat(join(restricted, 'scripts/pack-release.ts'))).mode & 0o777, 0o600);
  assert.equal((await stat(join(restricted, 'dist/scripts/anyswarm.js'))).mode & 0o777, 0o700);

  const digests = [];
  for (const [mask, cwd] of [['022', checkout], ['077', restricted]]) {
    const { stdout } = await execute('sh', ['-c', 'umask "$1"; exec npm run --silent pack:release -- "$2" --skip-build',
      'pack', mask, join(directory, mask)], { cwd, timeout: 25_000 });
    digests.push(createHash('sha256').update(await readFile(stdout.trim())).digest('hex'));
  }
  assert.equal(digests[0], digests[1]);
});

test('shipped image contexts contain every COPY input and install their locked dependencies offline', { timeout: 60_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-image-build-inputs-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { archive } = await preparePackageArchive(directory);
  const listing = await execute('tar', ['-tzf', archive], { timeout: 5000, maxBuffer: 4 * 1024 ** 2 });
  const files = listing.stdout.trim().split('\n').filter(path => !path.endsWith('/')).map(path => path.replace(/^package\//, ''));
  await execute('tar', ['-xzf', archive, '-C', directory]);
  const root = join(directory, 'package');
  const composePath = join(root, 'use-cases/taskpool/deploy/service-hosts/compose.yaml');
  const compose = await readFile(composePath, 'utf8');
  const context = compose.match(/^  context: (.+)$/m)?.[1];
  const recipe = compose.match(/^  dockerfile: (.+)$/m)?.[1];
  assert.ok(context && recipe, 'TaskPool Compose declares its build context and Dockerfile');
  const composeRoot = resolve(dirname(composePath), context);
  assert.equal(composeRoot, root, 'TaskPool Compose builds from the installed package root');
  await readFile(resolve(composeRoot, recipe), 'utf8');
  for (const recipe of [
    'deploy/worker/Dockerfile',
    'use-cases/taskpool/deploy/service-hosts/Dockerfile',
    'examples/services/mathlib-search/Dockerfile',
  ]) {
    const dockerfile = await readFile(join(root, recipe), 'utf8');
    for (const line of dockerfile.split('\n').filter(line => line.startsWith('COPY ') && !line.includes('--from='))) {
      const inputs = line.split(/\s+/).slice(1, -1).filter(part => !part.startsWith('--'));
      for (const input of inputs) {
        if (recipe === 'deploy/worker/Dockerfile' && input === 'executor/') continue;
        assert.ok(files.some(path => matchesGlob(path, input) || path.startsWith(`${input}/`)), `${recipe} COPY input is absent from the archive: ${input}`);
      }
    }
  }
  for (const resource of [
    'deploy/opensandbox/config.toml', 'use-cases/taskpool/deploy/service-hosts/compose.yaml', 'dist/deploy/worker/pi-models.json',
    'examples/services/mathlib-search/service.json', 'examples/services/mathlib-search/SKILL.md',
    'examples/services/mathlib-search/references/loogle.md', 'dist/examples/services/mathlib-search/service.js',
  ]) {
    assert.ok(files.includes(resource), `runtime or deployment resource is absent from the archive: ${resource}`);
  }
  const build = join(directory, 'service-build');
  await mkdir(build);
  await copyFile(join(root, 'package.development.json'), join(build, 'package.json'));
  await copyFile(join(root, 'npm-shrinkwrap.development.json'), join(build, 'npm-shrinkwrap.json'));
  await execute('npm', ['ci', '--offline', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: build, timeout: 30_000, maxBuffer: 4 * 1024 ** 2,
  });
  const compiler = JSON.parse(await readFile(join(build, 'node_modules/typescript/package.json'), 'utf8'));
  assert.match(compiler.version, /^7\./);
  for (const lock of ['npm-shrinkwrap.json', 'npm-shrinkwrap.development.json']) {
    const packages = JSON.parse(await readFile(join(root, lock), 'utf8')).packages;
    assert.ok(Object.keys(packages).every(name => !name.endsWith('/pi-tui')));
  }
  await assert.rejects(readFile(join(build, 'node_modules/@earendil-works/pi-coding-agent/package.json')), { code: 'ENOENT' });
  await execute('npm', ['ci', '--offline', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: root, timeout: 30_000, maxBuffer: 4 * 1024 ** 2,
  });
  await assert.rejects(readFile(join(root, 'node_modules/@earendil-works/pi-coding-agent/package.json')), { code: 'ENOENT' });
  await rm(join(root, 'node_modules'), { recursive: true });
  await execute('npm', ['install', '--offline', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: root, timeout: 15_000, maxBuffer: 4 * 1024 ** 2,
  });
  await assert.rejects(readFile(join(root, 'node_modules/@earendil-works/pi-coding-agent/package.json')), { code: 'ENOENT' });
});
