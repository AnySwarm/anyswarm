import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { writeSync } from 'node:fs';
import { verifyExportedSdk } from './anyswarm-eject.js';
import type { Harness } from '../src/harness/project-harness.js';
import { installSourceLoader } from '../src/harness/typescript-loader.js';
import { parseAnySwarmCommand } from './anyswarm-arguments.js';

const [, , entry, ...args] = process.argv;
if (!entry) throw new TypeError('A TypeScript or JavaScript entry file is required');
const filename = resolve(entry);
process.argv = [process.execPath, filename, ...args];
installSourceLoader();

const hasOption = (name: string, value: string) => args.includes(`${name}=${value}`) ||
  args.some((arg, index) => arg === name && args[index + 1] === value);
const hasPrompt = args.some(arg => arg === '--prompt' || arg.startsWith('--prompt='));
const outputsRecords = !hasOption('--mode', 'tui') &&
  (hasPrompt || hasOption('--mode', 'foreground') || hasOption('--mode', 'rpc'));

type SourceModule = { default?: Harness };
const isHarness = (source: SourceModule): source is { default: Harness } =>
  source.default?.apiVersion === 1 && typeof source.default.run === 'function';
const isInteractiveOnly = (harness: Harness) => harness.lifetimes?.includes('interactive') && !harness.lifetimes.includes('task');

async function importWithDiagnostics<T>(load: () => Promise<T>, useStderr = true): Promise<T> {
  if (!useStderr) return load();
  const stdout = process.stdout.write;
  process.stdout.write = process.stderr.write.bind(process.stderr);
  try { return await load(); } finally { process.stdout.write = stdout; }
}

async function importImplicitSource(load: () => Promise<SourceModule>) {
  const stdout = process.stdout.write;
  const pending: Buffer[] = [];
  // A script may exit from its top level without returning a module namespace.
  const flushOnExit = () => {
    for (const chunk of pending) writeSync(process.stdout.fd, chunk);
  };
  process.once('exit', flushOnExit);
  type WriteCallback = (error?: Error | null) => void;
  process.stdout.write = (chunk: string | Uint8Array, encoding?: BufferEncoding | WriteCallback, callback?: WriteCallback) => {
    pending.push(typeof chunk === 'string' ? Buffer.from(chunk, typeof encoding === 'string' ? encoding : undefined) : Buffer.from(chunk));
    const done = typeof encoding === 'function' ? encoding : callback;
    if (done) process.nextTick(done);
    return true;
  };
  let destination: NodeJS.WriteStream = process.stderr;
  try {
    const source = await load();
    if (!isHarness(source) || isInteractiveOnly(source.default)) destination = process.stdout;
    return source;
  } finally {
    process.stdout.write = stdout;
    process.off('exit', flushOnExit);
    for (const chunk of pending) destination.write(chunk);
  }
}

try {
  let sdkEntry: string | undefined;
  try { sdkEntry = createRequire(pathToFileURL(filename)).resolve('@anyswarm/core'); }
  catch { /* With no project SDK, source imports fall back to the CLI package. */ }
  await verifyExportedSdk(filename, sdkEntry ? resolve(dirname(sdkEntry), '../../..') : undefined);
  const load = (): Promise<SourceModule> => import(pathToFileURL(filename).href);
  const source = await (args.length ? importWithDiagnostics(load, outputsRecords) : importImplicitSource(load));
  if (isHarness(source)) {
    const command = parseAnySwarmCommand(['--harness', filename,
      ...(args.length || isInteractiveOnly(source.default) ? args : ['--prompt', 'Run this Harness.'])]);
    if ('help' in command) {
      console.log(command.help);
    } else if (command.command === 'tui') {
      const { runAnySwarmTui } = await import('./anyswarm-tui.js');
      process.exit(await runAnySwarmTui(command, process.cwd()));
    } else if (command.command === 'harness') {
      if (command.configPath) {
        const configPath = resolve(command.configPath);
        const { loadAnySwarmConfig } = await import('../src/core/sandbox/sandbox-connection.js');
        await importWithDiagnostics(() => loadAnySwarmConfig(configPath));
      }
      const { runProjectCommand } = await import('./anyswarm-project.js');
      process.exitCode = await runProjectCommand(command, process.cwd(), {
        onSourceError(error) { console.error(error instanceof Error ? error.stack : String(error)); },
      });
    } else throw new TypeError('Harness arguments must use TUI, foreground or RPC options');
  }
} catch (error) {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
}
