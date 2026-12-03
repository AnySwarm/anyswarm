import { execFile } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const packageName = '@anyswarm/core';
const packageRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));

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
  const latest = packageName + '@latest';
  if (path.includes('/.pnpm/') || path.includes('/pnpm/global/')) {
    return `Use pnpm in the original scope: pnpm add${path.includes('/pnpm/global/') ? ' --global' : ''} ${latest}. Package: ${path}.`;
  }
  if (path.includes('/.yarn/') || path.includes('/yarn/global/')) {
    return `Use Yarn in the original scope: yarn ${path.includes('/yarn/global/') ? 'global ' : ''}add ${latest}. Package: ${path}.`;
  }
  if (path.includes('/node_modules/')) {
    const prefix = path.slice(0, path.lastIndexOf('/node_modules/'));
    return `To change this project's SDK explicitly, run npm install --prefix ${quoted(prefix)} ${latest}. Package: ${path}.`;
  }
  return `Update the package in its original installation scope. Package: ${path}.`;
}

export async function updateAnySwarm(signal: AbortSignal) {
  const { version } = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
  const path = resolve(process.argv[1]);
  const prefix = await npmGlobalPrefix(path, signal);
  const result = { ok: false, before: version, path, packageRoot, environment: 'separate' };
  if (prefix) return {
    ...result, ok: true, after: version, source: 'npm global', result: 'preserved',
    detail: `This CLI was installed with npm. Update it with \`npm install -g --prefix ${quoted(prefix)} ${packageName}@latest\`.`,
  };
  return { ...result, source: 'other', detail: packageManagerRemedy(packageRoot) };
}
