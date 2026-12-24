import { spawn } from 'node:child_process';
import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { goal, runDirectory } = await import(new URL('./case.ts', import.meta.url).href);
const [config, window] = process.argv.slice(2);
const timeout = Number(window);
if (!config || !Number.isSafeInteger(timeout) || timeout < 1_000 || timeout > 3_600_000) {
  throw new TypeError('Usage: node benchmarks/programbench-pastel/pastel-code.ts <trusted-config.ts> <work-limit-ms>');
}
const configuration = await realpath(config);
const run = await runDirectory('code');
const project = join(run, 'submission');
const reports = join(run, 'reports');
await mkdir(project, { mode: 0o700 });
const installed = process.env.PROGRAMBENCH_ANYS;
const cli = installed ? await realpath(installed) : fileURLToPath(new URL('../../dist/scripts/anyswarm.js', import.meta.url));
const harness = fileURLToPath(new URL('../use-cases/code/project.js', pathToFileURL(cli)));
const child = spawn(process.execPath, [cli, '--harness', harness,
  '--cwd', project, '--config', configuration, '--output-dir', reports, '--prompt', goal], { stdio: 'inherit' });
console.error(JSON.stringify({ project, reports, deadlineMs: timeout }));
const timer = setTimeout(() => child.kill('SIGTERM'), timeout);
const interrupt = () => child.kill('SIGTERM');
process.on('SIGINT', interrupt);
process.on('SIGTERM', interrupt);
try {
  process.exitCode = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', code => resolve(code ?? 1));
  });
} finally {
  clearTimeout(timer);
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', interrupt);
}
