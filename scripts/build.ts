import { spawnSync } from 'node:child_process';
import { chmod, cp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = resolve(root, 'dist');
const compiler = fileURLToPath(new URL('./bin/tsc', import.meta.resolve('typescript/package.json')));

function compile(project: string) {
  const result = spawnSync(process.execPath, [compiler, '--project', project], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

await rm(resolve(root, 'node_modules/.anyswarm-setup-build'), { force: true });
await rm(dist, { recursive: true, force: true });
compile('tsconfig.json');

// Preserve the relative locations used by runtime scripts and compiled tests.
// The Docker build supplies the production trees only.
for (const directory of ['src', 'scripts', 'deploy', 'examples', 'use-cases', 'benchmarks/fate', 'benchmarks/lead-worker-orders', 'benchmarks/kubernetes', 'test']) {
  const source = resolve(root, directory);
  if (!(await stat(source).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  }))) continue;
  if (directory === 'test') compile('tsconfig.tests.json');
  await cp(source, resolve(dist, directory), {
    recursive: true,
    filter: path => {
      const name = relative(root, path).split(sep).join('/');
      if (/^(?:examples|use-cases)\/[^/]+\/(?:[^/]+-runs|experiments)(?:\/|$)/.test(name)) return false;
      if (/(?:^|\/)(?:dist|node_modules|\.anyswarm|__pycache__)(?:\/|$)/.test(name)) return false;
      if (/^(?:examples|use-cases)\/(?:[^/]+\/)+(?:package(?:-lock)?|tsconfig)\.json$/.test(name)) return false;
      return !/\.[cm]?[jt]s$/.test(name) || name.startsWith('benchmarks/lead-worker-orders/fixtures/');
    },
  });
}

// TypeScript emits package boundaries for separately installable examples.
// The bundled CLI resolves those same modules inside the SDK package scope.
for (const group of ['examples', 'use-cases']) {
  const directory = resolve(dist, group);
  if (!(await stat(directory).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  }))) continue;
  for (const path of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (path.isFile() && path.name === 'package.json') {
      await rm(resolve(path.parentPath, path.name), { force: true });
    }
  }
}

// Ship the zero-dependency Trace Viewer modules and browser assets alongside compiled src/.
const traceViewerSource = resolve(root, 'src/trace-viewer');
if (await stat(traceViewerSource).catch(error => {
  if (error.code === 'ENOENT') return null;
  throw error;
})) {
  await cp(traceViewerSource, resolve(dist, 'src/trace-viewer'), { recursive: true });
}

for (const name of ['anyswarm', 'swarm']) {
  await chmod(resolve(dist, `scripts/${name}.js`), 0o755);
}

const revision = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
const status = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
await writeFile(resolve(dist, 'scripts/build-provenance.json'), JSON.stringify({
  commit: revision.status === 0 ? revision.stdout.trim() : null,
  dirty: status.status === 0 ? Boolean(status.stdout.trim()) : null,
}) + '\n');
