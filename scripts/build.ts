import { spawnSync } from 'node:child_process';
import { chmod, copyFile, readdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = resolve(root, 'dist');
const compiler = fileURLToPath(new URL('./bin/tsc', import.meta.resolve('typescript/package.json')));
await rm(dist, { recursive: true, force: true });
for (const project of ['tsconfig.json', 'tsconfig.tests.json']) {
  const result = spawnSync(process.execPath, [compiler, '--project', project], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

await copyFile(resolve(root, 'benchmarks/expressiveness/git/job.py'), resolve(dist, 'benchmarks/expressiveness/git/job.py'));
const evaluation = 'benchmarks/expressiveness/evaluation';
for (const file of await readdir(resolve(root, evaluation))) {
  if (file.endsWith('.py')) await copyFile(resolve(root, evaluation, file), resolve(dist, evaluation, file));
}

// These non-TS files are required by the supervised process adapter.
for (const name of ['supervisor.py', 'darwin-pair.py', 'intent.schema.json']) {
  await copyFile(resolve(root, 'src/process', name), resolve(dist, 'src/process', name));
}
await chmod(resolve(dist, 'scripts/anyswarm.js'), 0o755);
const revision = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
const status = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
await writeFile(resolve(dist, 'scripts/build-provenance.json'), JSON.stringify({
  commit: revision.status === 0 ? revision.stdout.trim() : null,
  dirty: status.status === 0 ? Boolean(status.stdout.trim()) : null,
}) + '\n');
