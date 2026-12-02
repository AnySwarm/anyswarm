import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { access, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { ExecutorKind } from '../backend-config.js';
import { executorVersion } from '../executor-adapter.js';

const execute = promisify(execFile);
const packageNames = { pi: '@earendil-works/pi-coding-agent', codex: '@openai/codex' } as const;

export type LocalExecutorSelection = { kind: ExecutorKind; entry: string; version?: string };
type Package = {
  name?: string;
  version?: string;
  bin?: Record<string, string>;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};

export function executorFailure(message: string) {
  return Object.assign(new Error(message), { code: 'LOCAL_EXECUTOR_UNAVAILABLE' });
}

export async function findExecutorEntry(kind: ExecutorKind, accepts?: (entry: string) => Promise<boolean>) {
  for (const base of (process.env.PATH ?? '').split(':')) {
    if (!isAbsolute(base)) continue;
    const entry = join(base, kind);
    if (await access(entry, constants.X_OK).then(() => true, () => false) && (!accepts || await accepts(entry))) return entry;
  }
}

function below(parent: string, path: string) {
  const part = relative(parent, path);
  return part !== '' && part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}

async function readPackage(directory: string): Promise<Package> {
  return JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
}

async function locatePackage(selection: LocalExecutorSelection, signal: AbortSignal) {
  const { kind } = selection;
  const name = packageNames[kind];
  const notSupported = () => executorFailure(`Unsupported ${kind} installation at ${selection.entry}. Install ${name} with npm and select its executable.`);
  if (!isAbsolute(selection.entry)) throw notSupported();
  const executable = await realpath(selection.entry).catch(() => { throw notSupported(); });
  let directory = dirname(executable);
  while (directory !== dirname(directory) && !directory.endsWith(sep + 'node_modules' + sep + name)) {
    directory = dirname(directory);
  }
  const npm = directory.endsWith(sep + 'node_modules' + sep + name);
  if (!npm && !(process.platform === 'darwin' && kind === 'codex' && basename(executable) === 'codex')) throw notSupported();
  const moduleRoot = dirname(dirname(directory));
  const metadata = npm ? await readPackage(directory).catch(() => { throw notSupported(); }) : undefined;
  if (metadata) {
    const entry = metadata.bin?.[kind];
    if (metadata.name !== name || !entry || !below(directory, executable) || resolve(directory, entry) !== executable) throw notSupported();
  }
  const home = await mkdtemp(join(tmpdir(), 'anyswarm-executor-probe-'));
  try {
    const { stdout } = await execute(executable, ['--version'], {
      signal, timeout: 10_000, maxBuffer: 65_536,
      env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home },
    }).catch(() => {
      signal.throwIfAborted();
      throw executorFailure(`Could not run ${kind} --version at ${selection.entry}. Check the installation and its dependencies.`);
    });
    const reported = stdout.trim();
    const version = kind === 'pi' ? reported : /^codex-cli (.+)$/.exec(reported)?.[1];
    if (!executorVersion(version) || (metadata && version !== metadata.version)) {
      throw executorFailure(`Could not verify the exact version of the selected ${kind} at ${selection.entry}.`);
    }
    if (selection.version !== undefined && selection.version !== version) {
      throw executorFailure(`The selected ${kind} at ${selection.entry} is ${version}, but ${selection.version} was requested.`);
    }
    return { directory, moduleRoot, metadata, version, executable };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

export async function checkLocalExecutor(selection: LocalExecutorSelection, signal: AbortSignal) {
  const { version } = await locatePackage(selection, signal);
  return version;
}

const dependencyName = /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/i;

async function resolveDependency(directory: string, moduleRoot: string, name: string) {
  if (!dependencyName.test(name)) throw executorFailure('The selected executor has an invalid dependency name.');
  for (let cursor = directory; below(moduleRoot, cursor); cursor = dirname(cursor)) {
    if (basename(cursor) === 'node_modules') continue;
    const path = join(cursor, 'node_modules', name);
    if (await access(join(path, 'package.json')).then(() => true, () => false)) return path;
  }
  const path = join(moduleRoot, name);
  if (await access(join(path, 'package.json')).then(() => true, () => false)) return path;
}

const privateFiles = new Set(['.npmrc', '.ssh', '.git', '.env', 'auth.json']);

export async function snapshotLinuxExecutor(selection: LocalExecutorSelection, destination: string,
  { image, platform, signal }: { image: string; platform: string; signal: AbortSignal }) {
  const { version } = await locatePackage(selection, signal);
  const name = packageNames[selection.kind];
  const container = `anyswarm-executor-${randomUUID()}`;
  const cache = join(homedir(), '.cache', 'anyswarm', 'executor-npm', platform.replace('/', '-'));
  await mkdir(destination, { recursive: true });
  await mkdir(cache, { recursive: true, mode: 0o700 });
  const cacheInfo = await lstat(cache);
  if (!cacheInfo.isDirectory() || cacheInfo.uid !== process.getuid?.() || (cacheInfo.mode & 0o077) !== 0) {
    throw executorFailure('The local executor npm cache must be an owner-only directory.');
  }
  try {
    await execute('docker', ['run', '--rm', '--name', container, '--platform', platform,
      '--mount', `type=bind,source=${await realpath(destination)},target=/out`,
      '--mount', `type=bind,source=${await realpath(cache)},target=/npm-cache`, '--entrypoint', 'sh', image, '-eu', '-c', `
        cd /tmp
        npm install --prefix /tmp/executor --save-exact --omit=dev --ignore-scripts --no-bin-links \\
          --cache /npm-cache --no-audit --no-fund --fetch-retries=1 --fetch-timeout=120000 --registry=https://registry.npmjs.org/ "$1"
        node -e 'const pkg = require(process.argv[1]); const entry = pkg.bin[process.argv[3]]; if (pkg.version !== process.argv[2] || typeof entry !== "string") process.exit(1); process.stdout.write(entry);' "/tmp/executor/node_modules/$2/package.json" "$3" "$4" > /out/entry
        tar --create --file=/out/program.tar --directory=/tmp/executor/node_modules --format=gnu \\
          --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --mode=u=rwX,go=rX --hard-dereference \\
          --exclude=.package-lock.json .
      `, 'prepare-executor', `${name}@${version}`, name, version, selection.kind], { signal, timeout: 600_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
  } catch {
    signal.throwIfAborted();
    throw executorFailure(`Could not prepare ${name}@${version} for ${platform}. Check registry access from Docker and availability of the exact Linux package.`);
  } finally {
    await execute('docker', ['rm', '-f', container], { timeout: 10_000 }).catch(() => {});
  }
  // Recheck the selected executable after Linux material generation, as on Linux.
  if (await checkLocalExecutor(selection, signal) !== version) throw executorFailure('The selected installation changed during preparation.');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(join(destination, 'program.tar'), { signal })) hash.update(chunk);
  const digest = hash.digest('hex');
  await writeFile(join(destination, 'SHA256SUMS'), `${digest}  program.tar\n`);
  const entry = await readFile(join(destination, 'entry'), 'utf8');
  if (!entry || isAbsolute(entry) || entry.split('/').includes('..')) throw executorFailure('Linux executor package has an invalid executable entry.');
  return { ...selection, version, digest, guestEntry: `node_modules/${name}/${entry}` };
}

export async function snapshotLocalExecutor(selection: LocalExecutorSelection, destination: string, signal: AbortSignal) {
  const installation = await locatePackage(selection, signal);
  const { directory, moduleRoot, metadata, executable, version } = installation;
  if (!metadata) throw executorFailure('This platform requires an npm installation of the selected executor.');
  const packages = new Set<string>();
  const files: string[] = [];
  await mkdir(destination, { recursive: true });

  async function copyPackage(path: string, definition?: Package) {
    if (packages.has(path)) return;
    if (await realpath(path) !== path) throw executorFailure('The selected npm tree contains a linked package. Use an ordinary npm installation.');
    packages.add(path);
    await collectFiles(path);
    const data = definition ?? await readPackage(path);
    const dependencies = { ...data.dependencies, ...data.peerDependencies, ...data.optionalDependencies };
    for (const name of Object.keys(dependencies).sort()) {
      const dependency = await resolveDependency(path, moduleRoot, name);
      if (dependency) await copyPackage(dependency);
      else if (!data.optionalDependencies?.[name] && !data.peerDependenciesMeta?.[name]?.optional) {
        throw executorFailure(`The selected ${selection.kind} installation is missing ${name}. Reinstall it with npm and retry.`);
      }
    }
  }

  async function collectFiles(path: string) {
    signal.throwIfAborted();
    const entries = await readdir(path, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (entry.name === 'node_modules' || privateFiles.has(entry.name) || entry.name.startsWith('.env.')) continue;
      const source = join(path, entry.name);
      if (entry.isDirectory()) await collectFiles(source);
      else if (entry.isFile()) files.push(relative(moduleRoot, source));
      else throw executorFailure('The selected npm tree contains a linked or non-regular program file.');
    }
  }

  await copyPackage(directory, metadata);
  const bundle = join(destination, 'program.tar');
  const list = join(destination, 'files.list');
  await writeFile(list, files.join('\0') + '\0');
  try {
    await execute('tar', [
      '--create', '--file', bundle, '--directory', moduleRoot, '--null', '--verbatim-files-from', '--no-recursion',
      '--format=gnu', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '--mode=u=rwX,go=rX',
      '--hard-dereference', '--files-from', list,
    ], { signal, timeout: 120_000 }).catch(() => {
      signal.throwIfAborted();
      throw executorFailure('Could not capture the selected executor files. Finish any Agent update and retry.');
    });
  } finally {
    await rm(list, { force: true });
  }
  if (await realpath(selection.entry) !== executable || (await readPackage(directory)).version !== version) {
    throw executorFailure('The selected installation changed during preparation. Finish the Agent update, then retry.');
  }
  const { stdout } = await execute('sha256sum', [bundle], { signal, timeout: 60_000 });
  const digest = stdout.trim().split(/\s+/, 1)[0];
  await writeFile(join(destination, 'SHA256SUMS'), `${digest}  program.tar\n`);
  return { ...selection, version, digest, guestEntry: 'node_modules/' + relative(moduleRoot, executable) };
}
