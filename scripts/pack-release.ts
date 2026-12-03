import { execFile, spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const [destination, ...options] = process.argv.slice(2);
let skipBuild = false;
let releaseVersion: string | undefined;
for (let index = 0; index < options.length; index++) {
  const option = options[index];
  if (option === '--skip-build' && !skipBuild) skipBuild = true;
  else if (option === '--version' && releaseVersion === undefined) releaseVersion = options[++index];
  else throw new Error(`Unsupported or repeated pack option: ${option}`);
}
if (!destination || options.includes('--version') && !releaseVersion) {
  throw new Error('Usage: npm run pack:release -- <output-directory> [--skip-build] [--version <next-version>]');
}
if (releaseVersion !== undefined && !/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-next\.[1-9][0-9]*\.g[a-f0-9]{12}$/.test(releaseVersion)) {
  throw new Error('A staged version override must be an immutable next release version');
}

// Keep the build and staging umask independent of the caller.
process.umask(0o022);

const run = promisify(execFile);
const repository = resolve(import.meta.dirname, '..');
const output = resolve(destination);
if (!skipBuild) {
  const build = spawnSync('npm', ['run', 'build'], { cwd: repository, stdio: ['ignore', 2, 2] });
  if (build.error) throw build.error;
  if (build.status !== 0) process.exit(build.status ?? 1);
}

async function pack(directory: string, destination: string): Promise<string> {
  const { stdout } = await run('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', destination], {
    cwd: directory, maxBuffer: 4 * 1024 ** 2,
  });
  return JSON.parse(stdout)[0].filename;
}

const temporary = await mkdtemp(join(tmpdir(), 'anyswarm-pack-release-'));
try {
  // Start from npm's allowlist so private checkout files never enter staging.
  const sourceArchive = await pack(repository, temporary);
  await run('tar', ['-xzf', join(temporary, sourceArchive), '-C', temporary]);
  const staged = join(temporary, 'package');
  const manifestPath = join(staged, 'package.json');
  const lockPath = join(staged, 'npm-shrinkwrap.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (releaseVersion) {
    manifest.version = releaseVersion;
    const sourceLock = JSON.parse(await readFile(lockPath, 'utf8'));
    if (sourceLock.lockfileVersion !== 3 || !sourceLock.packages?.['']) {
      throw new Error('Release packaging requires a v3 npm shrinkwrap with root package metadata');
    }
    sourceLock.version = releaseVersion;
    sourceLock.packages[''].version = releaseVersion;
    await writeFile(lockPath, JSON.stringify(sourceLock, null, 2) + '\n');
  }
  // Service images compile TypeScript. The Pi installation belongs to the executor.
  delete manifest.devDependencies?.['@earendil-works/pi-coding-agent'];
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  await run('npm', ['install', '--package-lock-only', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: staged });
  const lock = JSON.parse(await readFile(lockPath, 'utf8'));
  if (lock.lockfileVersion !== 3 || !lock.packages?.['']) {
    throw new Error('Release packaging requires a v3 npm shrinkwrap with root package metadata');
  }

  await rename(manifestPath, join(staged, 'package.development.json'));
  await rename(lockPath, join(staged, 'npm-shrinkwrap.development.json'));
  delete manifest.private;
  delete manifest.devDependencies;
  delete lock.packages[''].devDependencies;
  lock.packages = Object.fromEntries(
    Object.entries<{ dev?: boolean }>(lock.packages).filter(([, entry]) => !entry.dev),
  );
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  await writeFile(lockPath, JSON.stringify(lock, null, 2) + '\n');
  // npm records existing file modes, which can also depend on the checkout umask.
  for (const entry of await readdir(staged, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const { mode } = await stat(path);
    await chmod(path, mode & 0o111 ? 0o755 : 0o644);
  }
  await mkdir(output, { recursive: true });
  console.log(join(output, await pack(staged, output)));
} finally {
  await rm(temporary, { recursive: true, force: true });
}
