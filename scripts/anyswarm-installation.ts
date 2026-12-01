import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const packageName = '@luna-shi/anyswarm';
const packageRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const releaseRoot = 'https://github.com/AnySwarm/anyswarm/releases/download';
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const bins = ['anyswarm', 'swarm'] as const;
const installDirectory = (prefix: string) => join(prefix, 'lib', 'anyswarm');
const installedPackage = (stage: string) => join(stage, 'node_modules', packageName);
const installBin = (prefix: string, name: typeof bins[number]) => join(prefix, 'bin', name);

type Installation = {
  schema: 1;
  version: string;
  prefix: string;
  source: string;
  sha256: string;
};

async function manifest(root: string): Promise<{ name: string; version: string }> {
  return JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
}

export async function archiveDigest(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function replaceLink(path: string, target: string) {
  const temporary = join(dirname(path), `.anyswarm-link-${randomUUID()}`);
  try {
    await symlink(target, temporary);
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function inspectLink(path: string) {
  try { return await readlink(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    if ((error as NodeJS.ErrnoException).code === 'EINVAL') throw new Error(`The regular file at ${path} belongs to another installation.`);
    throw error;
  }
}

function currentPath(prefix: string) {
  return join(installDirectory(prefix), 'current');
}

function binTarget(prefix: string, name: typeof bins[number]) {
  return relative(join(prefix, 'bin'), join(currentPath(prefix), 'node_modules', '.bin', name));
}

async function lockActivation<T>(prefix: string, action: () => Promise<T>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const lock = join(installDirectory(prefix), 'activation-flock');
  const child = spawn('flock', ['--exclusive', '--timeout', '15', lock, process.execPath, '-e',
    'console.log("locked"); process.stdin.resume()'], { stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.on('error', () => {});
  const cancelled = () => child.kill();
  signal?.addEventListener('abort', cancelled, { once: true });
  if (signal?.aborted) cancelled();
  try {
    await new Promise<void>((ready, reject) => {
      child.once('error', reject);
      child.once('exit', () => reject(new Error('The installation is busy. Retry after the other activation finishes.')));
      child.stdout.once('data', () => ready());
    });
    signal?.removeEventListener('abort', cancelled);
    signal?.throwIfAborted();
    return await action();
  } finally {
    signal?.removeEventListener('abort', cancelled);
    child.stdin.end();
  }
}

async function activate(prefix: string, stage: string, source: string, sha256: string, signal?: AbortSignal, expected?: string) {
  const root = installedPackage(stage);
  const { name, version } = await manifest(root);
  if (name !== packageName || !stableVersion.test(version)) throw new Error('The archive does not contain a stable AnySwarm distribution.');
  const { stdout } = await execute(join(stage, 'node_modules', '.bin', 'anyswarm'), ['--version'], {
    signal, timeout: 10_000, env: { ...process.env, NODE_OPTIONS: '' },
  });
  if (stdout.trim() !== version) throw new Error('The staged CLI did not report the package version.');
  await writeFile(join(stage, 'install.json'), JSON.stringify({ schema: 1, prefix, version, source, sha256 } satisfies Installation), { mode: 0o600 });
  await mkdir(join(prefix, 'bin'), { recursive: true });
  for (const bin of bins) {
    const path = join(stage, 'node_modules', '.bin', bin);
    if (await realpath(path) !== join(root, 'dist', 'scripts', `${bin}.js`)) {
      throw new Error(`The staged ${bin} entry does not belong to the package.`);
    }
    await access(path, constants.X_OK);
  }
  return lockActivation(prefix, async () => {
    const changed: { path: string; previous?: string }[] = [];
    try {
      const oldCurrent = await inspectLink(currentPath(prefix));
      if (expected !== undefined && (!oldCurrent || resolve(installDirectory(prefix), oldCurrent) !== expected)) {
        throw new Error('Another process already changed this installation. Run the current CLI to update.');
      }
      for (const bin of bins) {
        const path = installBin(prefix, bin);
        const target = binTarget(prefix, bin);
        const previous = await inspectLink(path);
        if (previous === target) continue;
        if (previous && resolve(dirname(path), previous) !== join(prefix, 'lib', 'node_modules', packageName, 'dist', 'scripts', `${bin}.js`)) {
          throw new Error(`The link at ${path} belongs to another installation.`);
        }
        await replaceLink(path, target);
        changed.push({ path, previous });
      }
      signal?.throwIfAborted();
      await replaceLink(currentPath(prefix), relative(installDirectory(prefix), stage));
      return { version, packageRoot: root, path: installBin(prefix, 'anyswarm') };
    } catch (error) {
      for (const { path, previous } of changed.reverse()) {
        if (previous) await replaceLink(path, previous);
        else await rm(path);
      }
      throw error;
    }
  }, signal);
}

async function managedInstallation(invocation: string, version: string) {
  const stage = resolve(packageRoot, '../../..');
  const installation = await readFile(join(stage, 'install.json'), 'utf8')
    .then(data => JSON.parse(data) as Installation).catch(() => undefined);
  if (!installation || installation.schema !== 1 || installation.version !== version ||
      typeof installation.prefix !== 'string' ||
      dirname(stage) !== join(installDirectory(installation.prefix), 'versions') ||
      await realpath(invocation).catch(() => '') !== join(packageRoot, 'dist', 'scripts', 'anyswarm.js')) return undefined;
  const entry = installBin(installation.prefix, 'anyswarm');
  if (await realpath(entry).catch(() => '') !== await realpath(invocation)) {
    throw new Error(`This CLI version is no longer active. Run ${entry} update.`);
  }
  return { ...installation, stage, entry };
}

async function fetchFile(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, headers: { 'User-Agent': 'AnySwarm-CLI' } });
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status} for the release material.`);
  return response;
}

async function latestRelease(signal: AbortSignal) {
  const response = await fetchFile('https://api.github.com/repos/AnySwarm/anyswarm/releases/latest', signal);
  const data = await response.json() as { tag_name?: string; prerelease?: boolean; draft?: boolean };
  const version = data.tag_name?.slice(1);
  if (!data.tag_name?.startsWith('v') || !version || !stableVersion.test(version) || data.draft || data.prerelease) {
    throw new Error('GitHub did not return a stable AnySwarm release.');
  }
  return version;
}

async function releaseArchive(version: string, temporary: string, signal: AbortSignal) {
  const directory = `${releaseRoot}/v${version}`;
  const filename = `luna-shi-anyswarm-${version}.tgz`;
  const checksums = await (await fetchFile(`${directory}/SHA256SUMS`, signal)).text();
  const digest = checksums.split('\n').map(line => line.trim().split(/\s+/))
    .find(([hash, name]) => name === filename && /^[a-f0-9]{64}$/.test(hash))?.[0];
  if (!digest) throw new Error('The release does not contain a checksum for the package.');
  const source = `${directory}/${filename}`;
  const response = await fetchFile(source, signal);
  const path = join(temporary, filename);
  await writeFile(path, response.body as unknown as AsyncIterable<Uint8Array>, { signal });
  return { path, source, digest };
}

const quoted = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

async function npmGlobalPrefix(invocation: string, signal: AbortSignal) {
  const prefix = await realpath(dirname(dirname(invocation))).catch(() => undefined);
  if (!prefix || dirname(invocation) !== join(prefix, 'bin') ||
      packageRoot !== join(prefix, 'lib', 'node_modules', packageName)) return undefined;
  if (await realpath(invocation).catch(() => '') !== join(packageRoot, 'dist', 'scripts', 'anyswarm.js')) return undefined;
  const { stdout } = await execute('npm', ['root', '--global', '--prefix', prefix], { signal, timeout: 10_000 })
    .catch(() => ({ stdout: '' }));
  return stdout.trim() === join(prefix, 'lib', 'node_modules') ? prefix : undefined;
}

function packageManagerRemedy(path: string) {
  const archive = 'https://github.com/AnySwarm/anyswarm/releases/latest/download/luna-shi-anyswarm.tgz';
  if (path.includes('/.pnpm/') || path.includes('/pnpm/global/')) {
    return `Use pnpm in the original scope: pnpm add${path.includes('/pnpm/global/') ? ' --global' : ''} ${archive}. Package: ${path}.`;
  }
  if (path.includes('/.yarn/') || path.includes('/yarn/global/')) {
    return `Use Yarn in the original scope: yarn ${path.includes('/yarn/global/') ? 'global ' : ''}add ${archive}. Package: ${path}.`;
  }
  if (path.includes('/node_modules/')) {
    const prefix = path.slice(0, path.lastIndexOf('/node_modules/'));
    return `To change this project's SDK explicitly, run npm install --prefix ${quoted(prefix)} ${archive}. Package: ${path}.`;
  }
  return `Review the installer at ${path} or select a prefix with npm_config_prefix before running the official installer: https://anyswarm.github.io/anyswarm/install.sh`;
}

export async function updateAnySwarm(
  options: { archive?: string; sha256?: string },
  signal: AbortSignal,
  progress: (message: string) => void,
) {
  const { version: before } = await manifest(packageRoot);
  const invocation = resolve(process.argv[1]);
  const installation = await managedInstallation(invocation, before);
  const npmPrefix = installation ? undefined : await npmGlobalPrefix(invocation, signal);
  if (!installation && !npmPrefix) return {
    ok: false, before, path: invocation, packageRoot, source: 'other',
    detail: packageManagerRemedy(packageRoot), environment: 'separate',
  };

  const status = { before, path: installation?.entry ?? invocation, packageRoot,
    source: installation?.source ?? 'npm global', environment: 'separate' };
  let temporary: string | undefined;
  let stage: string | undefined;
  let activated = false;
  try {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
    const release = options.archive ? undefined : await latestRelease(deadline);
    if (release) {
      const current = before.split('.').map(Number);
      const candidate = release.split('.').map(Number);
      const firstChange = candidate.findIndex((part, index) => part !== current[index]);
      if (firstChange < 0 || candidate[firstChange] < current[firstChange]) {
        return { ok: true, ...status, after: before, result: 'up-to-date' };
      }
    }
    const parent = installation ? installDirectory(installation.prefix) : tmpdir();
    temporary = await mkdtemp(join(parent, 'anyswarm-download-'));
    const archive = options.archive
      ? { path: resolve(options.archive), source: resolve(options.archive), digest: options.sha256! }
      : await releaseArchive(release!, temporary, deadline);
    if (await archiveDigest(archive.path) !== archive.digest) throw new Error('The archive SHA-256 does not match the expected checksum.');
    const verifiedArchive = join(temporary, 'verified.tgz');
    if (options.archive) {
      await writeFile(verifiedArchive, createReadStream(archive.path), { signal: deadline });
      if (await archiveDigest(verifiedArchive) !== archive.digest) throw new Error('The archive changed while it was being staged.');
    }
    progress(`Preparing ${release ? `AnySwarm ${release}` : 'the specified AnySwarm archive'}`);
    const approvedArchive = options.archive ? verifiedArchive : archive.path;
    const npmFlags = ['--omit=dev', '--prefer-offline', '--ignore-scripts', '--no-audit', '--no-fund'];
    stage = await mkdtemp(installation ? join(installDirectory(installation.prefix), 'versions', 'release-') : join(temporary, 'check-'));
    await execute('npm', ['install', '--prefix', stage, ...npmFlags, approvedArchive], { timeout: 120_000, signal: deadline });
    const { name, version } = await manifest(installedPackage(stage));
    if (release && version !== release) throw new Error('The release archive version does not match its release tag.');
    if (installation) {
      const updated = await activate(installation.prefix, stage, archive.source, archive.digest, deadline, installation.stage);
      activated = true;
      return { ok: true, ...status, ...updated, after: updated.version, source: archive.source, sha256: archive.digest, result: 'updated' };
    }
    if (name !== packageName || !stableVersion.test(version)) throw new Error('The archive does not contain a stable AnySwarm distribution.');
    const staged = await execute(join(stage, 'node_modules', '.bin', 'anyswarm'), ['--version'], { signal: deadline, timeout: 10_000 });
    if (staged.stdout.trim() !== version) throw new Error('The staged CLI did not report the package version.');
    if (!npmPrefix || await npmGlobalPrefix(invocation, deadline) !== npmPrefix || (await manifest(packageRoot)).version !== before) {
      throw new Error('The npm installation changed. Run its current CLI to update.');
    }
    await execute('npm', ['install', '--global', '--prefix', npmPrefix, ...npmFlags, approvedArchive], { timeout: 120_000, signal: deadline });
    const installed = await execute(invocation, ['--version'], { signal: deadline, timeout: 10_000 });
    if (installed.stdout.trim() !== version) throw new Error('The npm-installed CLI did not report the selected version.');
    return { ok: true, ...status, after: version, archive: archive.source, sha256: archive.digest, result: 'updated' };
  } catch (error) {
    const detail = error instanceof Error && 'cmd' in error
      ? 'A command failed while installing or verifying the staged CLI. Check npm connectivity and installation permissions.'
      : error instanceof Error ? error.message : String(error);
    const activePath = await realpath(status.path).catch(() => undefined);
    const preserved = installation && activePath === join(packageRoot, 'dist', 'scripts', 'anyswarm.js');
    return { ok: false, ...status, ...(preserved ? { after: before } : {}), result: preserved ? 'preserved' : 'failed', detail };
  } finally {
    if (temporary) await rm(temporary, { recursive: true, force: true }).catch(() => {});
    if (stage && !activated) await rm(stage, { recursive: true, force: true }).catch(() => {});
  }
}

export async function activateOfficialInstall(input: {
  prefix: string; stage: string; source: string; sha256: string; expectedVersion?: string;
}) {
  const prefix = await realpath(resolve(input.prefix));
  const stage = await realpath(resolve(input.stage));
  if (dirname(stage) !== join(installDirectory(prefix), 'versions')) throw new Error('The staged installation is outside the selected prefix.');
  if (!/^[a-f0-9]{64}$/.test(input.sha256)) throw new Error('A verified archive SHA-256 is required.');
  if (input.expectedVersion && (await manifest(installedPackage(stage))).version !== input.expectedVersion) {
    throw new Error('The archive version does not match the requested GitHub release.');
  }
  const result = await activate(prefix, stage, input.source, input.sha256);
  console.log(`Installed AnySwarm ${result.version} at ${result.path}`);
  console.log(`Package root: ${result.packageRoot}\nInstall source: ${input.source}\nArchive SHA-256: ${input.sha256}`);
  let resolvedOnPath: string | undefined;
  for (const entry of (process.env.PATH ?? '').split(':')) {
    const path = resolve(entry, 'anyswarm');
    if (await access(path, constants.X_OK).then(() => true, () => false)) {
      resolvedOnPath = path;
      break;
    }
  }
  if (resolvedOnPath !== result.path) {
    const directory = dirname(result.path);
    const display = directory === join(homedir(), '.local', 'bin') ? '"$HOME/.local/bin:$PATH"'
      : `'${directory.replaceAll("'", "'\\''")}':"$PATH"`;
    console.error(`Add the installation to PATH:\n  export PATH=${display}`);
  }
}

if (basename(process.argv[1] ?? '') === 'anyswarm-installation.js') {
  const [prefix, stage, source, sha256, expectedVersion] = process.argv.slice(2);
  try { await activateOfficialInstall({ prefix, stage, source, sha256, expectedVersion }); }
  catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
