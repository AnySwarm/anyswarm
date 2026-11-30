import { spawnSync } from 'node:child_process';
import { globSync, statSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const selectors = process.argv.slice(2);

function usageError(message: string): never {
  console.error(message);
  console.error("Usage: npm run test:focus -- <test/file.test.ts or 'test/*.test.ts'> ...");
  process.exit(1);
}

if (selectors.length === 0) usageError('Specify at least one test file or glob.');

function normalizePath(path: string): string {
  return posix.normalize(path.replaceAll('\\', '/'));
}

function isTestPath(path: string): boolean {
  return path.startsWith('test/') && path.endsWith('.test.ts');
}

const compiled = new Set<string>();
for (const selector of selectors) {
  const pattern = normalizePath(selector);
  if (!isTestPath(pattern)) usageError('Expected a .test.ts file or glob under test/: ' + selector);

  const matches = globSync(pattern, { cwd: root }).map(normalizePath);
  if (!matches.every(isTestPath)) usageError('Selection matched a path outside test/: ' + selector);

  const files = matches.filter(file => statSync(resolve(root, file)).isFile());
  if (files.length === 0) usageError('No test files match: ' + selector);
  for (const file of files) compiled.add(join('dist', file.replace(/\.ts$/, '.js')));
}

function runNode(args: string[]): number {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

const buildStatus = runNode(['scripts/build.ts']);
process.exit(buildStatus || runNode(['--test', '--test-concurrency=1', ...compiled]));
