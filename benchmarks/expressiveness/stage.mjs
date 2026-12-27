// Create a hash-pinned installed consumer. No models, install scripts or network.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const repository = fileURLToPath(new URL('../../', import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const run = (command, args, cwd) => execute(command, args, { cwd, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });

async function cleanRevision() {
  const revision = (await run('git', ['rev-parse', 'HEAD'], repository)).stdout.trim();
  assert.match(revision, /^[a-f0-9]{40,64}$/);
  assert.equal((await run('git', ['status', '--porcelain', '--untracked-files=normal'], repository)).stdout.trim(), '',
    'Staging requires a clean checkout, including untracked files');
  return revision;
}

async function filesUnder(root) {
  const found = [];
  async function walk(directory) {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a,b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name);
      const key = relative(root, path).split(sep).join('/');
      if (entry.isSymbolicLink() && key.startsWith('node_modules/.bin/')) continue;
      assert.ok(!entry.isSymbolicLink(), 'Unexpected staged symlink: ' + key);
      if (entry.isDirectory()) await walk(path);
      else { assert.ok(entry.isFile(), 'Unsupported staged file: ' + key); found.push(key); }
    }
  }
  await walk(root);
  return found;
}

async function copySelected(source, destination, accept) {
  let copied = 0;
  for (const path of await filesUnder(source)) {
    if (!accept(path)) continue;
    const target = join(destination, path);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(source, path), target);
    copied++;
  }
  assert.ok(copied > 0, 'No runtime files found in ' + source);
}

export async function stage(archive, destination) {
  const revision = await cleanRevision();
  const provenance = JSON.parse(await readFile(join(repository, 'dist/scripts/build-provenance.json'), 'utf8'));
  assert.deepEqual(provenance, { commit: revision, dirty: false }, 'Build the clean staging revision first');
  const sourceArchive = await realpath(resolve(archive));
  assert.ok((await lstat(sourceArchive)).isFile(), 'Archive must be a regular file');
  const requested = resolve(destination);
  const parent = await realpath(dirname(requested));
  const consumer = join(parent, relative(dirname(requested), requested));
  const inside = relative(repository, consumer);
  assert.ok(isAbsolute(inside) || inside === '..' || inside.startsWith('..' + sep), 'Consumer must be outside the checkout');
  let gitParent = false;
  try { await run('git', ['rev-parse', '--show-toplevel'], parent); gitParent = true; } catch { /* No enclosing checkout. */ }
  assert.equal(gitParent, false, 'Consumer must be outside every Git working tree');
  await mkdir(consumer, { mode: 0o700 }); // Deliberately refuses an existing directory.
  const archiveSha256 = hash(await readFile(sourceArchive));
  await copyFile(sourceArchive, join(consumer, 'sdk.tgz'));
  await writeFile(join(consumer, 'package.json'), JSON.stringify({ name: 'anyswarm-expressiveness-consumer', private: true, type: 'module' }, null, 2) + '\n');
  const cache = join(consumer, '.npm-cache');
  const userConfig = join(consumer, '.stage-user-npmrc');
  const globalConfig = join(consumer, '.stage-global-npmrc');
  await writeFile(userConfig, '');
  await writeFile(globalConfig, '');
  try {
    await run('npm', ['install', './sdk.tgz', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--cache', cache,
      '--userconfig=' + userConfig, '--globalconfig=' + globalConfig], consumer);
  } finally { await rm(cache, { recursive: true, force: true }); }
  const sdk = join(consumer, 'node_modules/@anyswarm/core');
  await copyFile(join(repository, 'dist/scripts/build-provenance.json'), join(consumer, 'runner-provenance.json'));
  try {
    const sdkProvenance = JSON.parse(await readFile(join(sdk, 'dist/scripts/build-provenance.json'), 'utf8'));
    assert.match(sdkProvenance.commit, /^[a-f0-9]{40,64}$/);
    assert.equal(sdkProvenance.dirty, false, 'Installed SDK provenance describes a dirty build');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  await copyFile(join(repository, '.github/verify-installed-program.mjs'), join(consumer, 'verify-installed-program.mjs'));
  await run(process.execPath, ['verify-installed-program.mjs', consumer], consumer);
  await copyFile(join(repository, 'benchmarks/expressiveness/stage-smoke.mjs'), join(consumer, 'deployment-extension.mjs'));
  await run(process.execPath, ['deployment-extension.mjs'], consumer);
  await copySelected(join(sdk, 'dist/examples/swarm-program/expressiveness'),
    join(consumer, 'examples/swarm-program/expressiveness'), path => path.endsWith('.js') && !path.endsWith('.test.js'));
  await copySelected(join(repository, 'dist/benchmarks/expressiveness'), join(consumer, 'benchmarks/expressiveness'),
    path => path.endsWith('.js') && !/(?:^|\/)[^/]*\.test\.js$/.test(path));
  await mkdir(join(consumer, 'benchmarks/expressiveness/git'), { recursive: true });
  await copyFile(join(repository, 'benchmarks/expressiveness/git/job.py'), join(consumer, 'benchmarks/expressiveness/git/job.py'));
  await copySelected(join(repository, 'benchmarks/expressiveness/evaluation'), join(consumer, 'benchmarks/expressiveness/evaluation'),
    path => !path.includes('/') && path.endsWith('.py'));
  for (const path of await filesUnder(join(consumer, 'examples/swarm-program/expressiveness'))) {
    const code = await readFile(join(consumer, 'examples/swarm-program/expressiveness', path), 'utf8');
    assert.doesNotMatch(code, /(?:from\s*|import\s*\()['"][^'"]*\/(?:dist\/)?src\//,
      'Examples must import the public installed SDK: ' + path);
  }
  await run(process.execPath, ['--input-type=module', '-e',
    "await import('./benchmarks/expressiveness/runner.js'); await import('./benchmarks/expressiveness/checks/teams.js')"], consumer);
  assert.equal(await cleanRevision(), revision, 'Checkout changed during staging');
  const files = {};
  for (const path of await filesUnder(consumer)) if (path !== 'stage.json') files[path] = hash(await readFile(join(consumer, path)));
  const manifest = { archiveSha256, revision, files };
  await writeFile(join(consumer, 'stage.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { consumer, archiveSha256, revision, files: Object.keys(files).length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  assert.equal(process.argv.length, 4, 'Usage: node benchmarks/expressiveness/stage.mjs <archive> <new-consumer-dir>');
  console.log(JSON.stringify(await stage(process.argv[2], process.argv[3])));
}
