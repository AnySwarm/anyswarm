import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { findPackageJSON } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const packageRoot = fileURLToPath(new URL('../..', import.meta.url));
const forbidden = /(?:^|\/)(?:\.env(?:\..*)?|node_modules|dist|runs?|experiments|\.git|\.anyswarm(?:-sdk)?)(?:\/|$)|\.(?:db|sqlite|sqlite3|log|ndjson|pem|key)$/i;
const reserved = new Set(['package.json', 'anyswarm-source.json']);
const packageSpecifier = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/;

function digestFiles(directory: string, files: readonly string[]) {
  const hash = createHash('sha256');
  for (const file of [...files].sort((left, right) => left.localeCompare(right, 'en'))) {
    const data = readFileSync(join(directory, file));
    hash.update(file).update('\0').update(String(data.length)).update('\0').update(data);
  }
  return hash.digest('hex');
}

async function installationSource() {
  const lock = await readFile(resolve(packageRoot, '../../.package-lock.json'), 'utf8').then(JSON.parse).catch(() => undefined);
  const installed = lock?.packages?.['node_modules/@anyswarm/core'];
  return { source: typeof installed?.resolved === 'string' ? installed.resolved : 'installed-package-content',
    integrity: typeof installed?.integrity === 'string' ? installed.integrity : null };
}

/** Export an application's explicit source allowlist and its installed SDK identity. */
export async function ejectSourceCommand(command: { application: string; directory: string }, cwd: string) {
  if (!/^[a-z0-9][a-z0-9_.-]*$/i.test(command.application)) throw new TypeError('Expected a bundled application name');
  if (command.application === 'super') {
    throw new Error('The super (Personal) template was retired. Keep the pinned SDK for existing exports. '
      + 'For a new Harness, run anyswarm eject example --dir <dir>.');
  }
  const application = command.application === 'example' ? 'authoring' : command.application;
  const group = ['autoresearch', 'code', 'subagents'].includes(application) ? 'use-cases' : 'examples';
  const sourceRoot = join(packageRoot, group, application);
  const manifest = await readFile(join(sourceRoot, 'eject.json'), 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') throw new Error(`The ${command.application} application has no source export in this package. Install a package containing its application manifest.`);
    throw error;
  });
  if (manifest.apiVersion !== 1 || typeof manifest.entry !== 'string' ||
      !/^(?:[\w.-]+\/)*[\w.-]+\.(?:ts|mts)$/.test(manifest.entry) ||
      !Array.isArray(manifest.files) || !manifest.files.includes(manifest.entry)) {
    throw new TypeError('Application source manifest requires apiVersion 1, an entry, and an explicit files list containing the entry');
  }
  const dependencies: unknown = manifest.dependencies ?? {};
  if (!dependencies || typeof dependencies !== 'object' || Array.isArray(dependencies) ||
      Object.entries(dependencies).some(([name, version]) =>
        name === '@anyswarm/core' || !packageSpecifier.test(name) || typeof version !== 'string' || !version.trim())) {
    throw new TypeError('Application source dependencies must be package specs. The SDK source is supplied by eject.');
  }
  const target = resolve(cwd, command.directory);
  const targetInfo = await lstat(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (targetInfo && (!targetInfo.isDirectory() || (await readdir(target)).length)) throw new Error('The export target must be an empty directory');
  await mkdir(dirname(target), { recursive: true });
  const staging = await mkdtemp(join(dirname(target), `.${basename(target)}-eject-`));
  try {
    for (const file of manifest.files) {
      if (typeof file !== 'string' || !file || isAbsolute(file) || file.includes('\\') || file.split('/').some(part => part === '..' || part === '.' || !part) || reserved.has(file) || forbidden.test(file)) {
        throw new TypeError('Application source manifest contains an unsafe or private path');
      }
      const source = join(sourceRoot, file);
      const info = await lstat(source);
      if (!info.isFile() || info.isSymbolicLink()) throw new TypeError('Application source exports must be regular files');
      // Each parent must also be a directory rather than a symlink to private state.
      let parent = dirname(source);
      while (parent !== sourceRoot) {
        if ((await lstat(parent)).isSymbolicLink()) throw new TypeError('Application source exports cannot traverse symlinks');
        parent = dirname(parent);
      }
      await mkdir(dirname(join(staging, file)), { recursive: true });
      await cp(source, join(staging, file), { errorOnExist: true, force: false });
    }
    const sdkDirectory = join(staging, '.anyswarm-sdk');
    await mkdir(sdkDirectory);
    const packed = await execute('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', sdkDirectory], {
      cwd: packageRoot, timeout: 60_000, maxBuffer: 4 * 1024 * 1024,
    });
    const packedPackage = JSON.parse(packed.stdout)[0];
    if (packedPackage.files.some((file: { path: string }) => file.path !== '.env.example' &&
        /(?:^|\/)(?:\.env(?:\..*)?|runs|experiments|[^/]+-runs)(?:\/|$)|\.(?:db|sqlite|sqlite3|pem|key|ndjson|jsonl)$/i.test(file.path))) {
      throw new Error('The installed SDK package contains private or runtime files and cannot be exported');
    }
    const archive = join(sdkDirectory, packedPackage.filename);
    const archiveSha256 = createHash('sha256').update(await readFile(archive)).digest('hex');
    await rename(archive, join(sdkDirectory, 'core.tgz'));
    const sdk = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
    const source = await readFile(join(packageRoot, 'dist/scripts/build-provenance.json'), 'utf8').then(JSON.parse).catch(() => null);
    const files: string[] = packedPackage.files.map((file: { path: string }) => file.path);
    const provenance = { schema: 2, application: command.application, source,
      sdk: { name: sdk.name, version: sdk.version, ...await installationSource(),
        archiveSha256, content: { sha256: digestFiles(packageRoot, files), files } } };
    await writeFile(join(staging, 'anyswarm-source.json'), JSON.stringify(provenance, null, 2) + '\n');
    await writeFile(join(staging, 'package.json'), JSON.stringify({ name: `anyswarm-${command.application}-source`, private: true,
      scripts: { start: `anyswarm run ./${manifest.entry}` }, dependencies: { ...dependencies, '@anyswarm/core': 'file:./.anyswarm-sdk/core.tgz' },
    }, null, 2) + '\n');
    if (targetInfo) await rmdir(target);
    await rename(staging, target);
    return { directory: target, entryPath: join(target, manifest.entry), provenancePath: join(target, 'anyswarm-source.json') };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** Verify the executing host and return a guard for SDK resolutions inside a source export. */
export async function verifyExportedSdk(entry: string) {
  let directory = dirname(entry);
  for (;;) {
    const manifest = await readFile(join(directory, 'anyswarm-source.json'), 'utf8').then(JSON.parse).catch(error => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (manifest) {
      const content = manifest.schema === 1 ? { sha256: manifest.sdk?.contentSha256, files: manifest.sdk?.files } :
        manifest.schema === 2 ? manifest.sdk?.content : undefined;
      const files = content?.files;
      if (typeof content?.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(content.sha256) ||
          !Array.isArray(files) || !files.length || files.some(file => typeof file !== 'string' || !file || isAbsolute(file) ||
            file.includes('\\') || file.split('/').some(part => !part || part === '.' || part === '..'))) {
        throw new Error('Invalid exported SDK provenance');
      }
      const mismatch = () => new Error('The source export requires its recorded SDK candidate. Run npm install in the exported directory and start it with npm run start.');
      const checked = new Set<string>();
      const verifyRoot = (root: string) => {
        if (checked.has(root)) return;
        let digest: string;
        try { digest = digestFiles(root, files); } catch { throw mismatch(); }
        if (digest !== content.sha256) throw mismatch();
        checked.add(root);
      };
      verifyRoot(resolve(packageRoot));
      return (url: string) => {
        let manifestPath: string | undefined;
        try { if (url.startsWith('file:')) manifestPath = findPackageJSON(url); } catch { throw mismatch(); }
        if (!manifestPath) throw mismatch();
        const root = dirname(manifestPath);
        if (!files.includes(relative(root, fileURLToPath(url)).split(sep).join('/'))) throw mismatch();
        verifyRoot(root);
      };
    }
    const parent = dirname(directory);
    if (parent === directory) return;
    directory = parent;
  }
}
