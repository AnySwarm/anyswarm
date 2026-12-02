import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire, registerHooks } from 'node:module';
import { closeSync, createReadStream, mkdtempSync, openSync, readSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';
import { verifyExportedSdk } from './anyswarm-eject.js';
import type { Harness } from '../src/harness/project-harness.js';
import { installSourceLoader } from '../src/harness/typescript-loader.js';
import { parseAnySwarmCommand } from './anyswarm-arguments.js';

const [, , entry, ...args] = process.argv;
if (!entry) throw new TypeError('A TypeScript or JavaScript entry file is required');
const filename = resolve(entry);
const entryUrl = pathToFileURL(filename).href;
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
  const { init, parse } = await import('es-module-lexer');
  await init;
  const stdout = process.stdout.write;
  let pending: number | undefined;
  const hook = registerHooks({ load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (url === entryUrl && loaded.format === 'module' && loaded.source !== undefined) {
      try {
        const code = typeof loaded.source === 'string' ? loaded.source : new TextDecoder().decode(loaded.source);
        const hasDefault = parse(code)[1].some(entry => 'name' in entry && entry.name === 'default' && !entry.typeOnly);
        if (!hasDefault) process.stdout.write = stdout;
      } catch { /* Let Node diagnose the source if the lexer cannot classify it. */ }
    }
    return loaded;
  } });
  type WriteCallback = (error?: Error | null) => void;
  process.stdout.write = (chunk: string | Uint8Array, encoding?: BufferEncoding | WriteCallback, callback?: WriteCallback) => {
    if (pending === undefined) {
      const directory = mkdtempSync(join(tmpdir(), 'anys-source-output-'));
      const path = join(directory, 'stdout');
      try {
        pending = openSync(path, 'wx+', 0o600);
        unlinkSync(path);
      } finally { rmdirSync(directory); }
    }
    writeFileSync(pending, chunk, typeof encoding === 'string' ? encoding : undefined);
    const done = typeof encoding === 'function' ? encoding : callback;
    if (done) process.nextTick(done);
    return true;
  };
  // A script may exit from its top level without returning a module namespace.
  const flushOnExit = () => {
    if (pending === undefined) return;
    const chunk = Buffer.alloc(64 * 1024);
    let position = 0;
    for (let size = readSync(pending, chunk, 0, chunk.length, position); size > 0;
      size = readSync(pending, chunk, 0, chunk.length, position)) {
      writeFileSync(process.stdout.fd, chunk.subarray(0, size));
      position += size;
    }
  };
  process.once('exit', flushOnExit);
  let destination: NodeJS.WriteStream = process.stderr;
  try {
    const source = await load();
    if (!isHarness(source) || isInteractiveOnly(source.default)) destination = process.stdout;
    return source;
  } finally {
    hook.deregister();
    process.stdout.write = stdout;
    process.off('exit', flushOnExit);
    if (pending !== undefined) {
      try {
        await pipeline(createReadStream('', { fd: pending, start: 0, autoClose: false }), destination, { end: false });
      } finally { closeSync(pending); }
    }
  }
}

try {
  let sdkEntry: string | undefined;
  try { sdkEntry = createRequire(pathToFileURL(filename)).resolve('@anyswarm/core'); }
  catch { /* With no project SDK, source imports fall back to the CLI package. */ }
  await verifyExportedSdk(filename, sdkEntry ? resolve(dirname(sdkEntry), '../../..') : undefined);
  const load = (): Promise<SourceModule> => import(entryUrl);
  const implicitTypeScript = args.length === 0 && /\.(?:ts|mts)$/.test(filename);
  const source = await (implicitTypeScript ? importImplicitSource(load) : importWithDiagnostics(load, outputsRecords));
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
