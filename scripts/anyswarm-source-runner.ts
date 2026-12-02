import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerHooks } from 'node:module';
import { closeSync, mkdtempSync, openSync, readSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { verifyExportedSdk } from './anyswarm-eject.js';
import type { Harness } from '../src/harness/project-harness.js';
import { installSourceLoader } from '../src/harness/typescript-loader.js';
import { parseAnySwarmCommand, parseHarnessSelection } from './anyswarm-arguments.js';

const [, , entry, ...args] = process.argv;
if (!entry) throw new TypeError('A TypeScript or JavaScript entry file is required');
const filename = resolve(entry);
const entryUrl = pathToFileURL(filename).href;
process.argv = [process.execPath, filename, ...args];
installSourceLoader();

const hasOption = (name: string, value: string) => args.includes(`${name}=${value}`) ||
  args.some((arg, index) => arg === name && args[index + 1] === value);
const modernFlags = args.some(arg => /^--(?:headless|rpc|cmd)(?:=|$)/.test(arg));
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
  let position = 0;
  let streaming = false;
  let interactiveOutput = false;
  let inputReplay: Promise<void> | undefined;
  const hook = registerHooks({ load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (url === entryUrl && loaded.format === 'module' && loaded.source !== undefined) {
      try {
        const code = typeof loaded.source === 'string' ? loaded.source : new TextDecoder().decode(loaded.source);
        const hasDefault = parse(code)[1].some(entry => 'name' in entry && entry.name === 'default' && !entry.typeOnly);
        if (!hasDefault) {
          streaming = true;
          process.stdout.write = stdout;
        }
      } catch { /* Let Node diagnose the source if the lexer cannot classify it. */ }
    }
    return loaded;
  } });
  type WriteCallback = (error?: Error | null) => void;
  process.stdout.write = (chunk: string | Uint8Array, encoding?: BufferEncoding | WriteCallback, callback?: WriteCallback) => {
    const charset = typeof encoding === 'string' ? encoding : undefined;
    const done = typeof encoding === 'function' ? encoding : callback;
    if (streaming && pending === undefined) {
      interactiveOutput = true;
      return stdout.call(process.stdout, chunk, charset, done);
    }
    if (pending === undefined) {
      const directory = mkdtempSync(join(tmpdir(), 'anys-source-output-'));
      const path = join(directory, 'stdout');
      try {
        pending = openSync(path, 'wx+', 0o600);
        unlinkSync(path);
      } finally { rmdirSync(directory); }
    }
    writeFileSync(pending, chunk, charset);
    if (done) process.nextTick(done);
    return true;
  };
  async function replay(destination: NodeJS.WriteStream) {
    const fd = pending;
    const write = destination === process.stdout ? stdout : destination.write;
    try {
      if (fd === undefined) return;
      const chunk = Buffer.alloc(64 * 1024);
      for (;;) {
        const size = readSync(fd, chunk, 0, chunk.length, position);
        if (!size) break;
        position += size;
        await new Promise<void>((done, reject) =>
          write.call(destination, chunk.subarray(0, size), undefined, error => error ? reject(error) : done()));
      }
    } finally {
      pending = undefined;
      if (fd !== undefined) closeSync(fd);
    }
  }
  const streamForInput = () => {
    if (streaming) return;
    streaming = true;
    interactiveOutput = pending !== undefined;
    inputReplay = replay(process.stdout);
    void inputReplay.catch(() => {});
  };
  const stdin = process.stdin;
  const read = stdin.read;
  const ownRead = Object.getOwnPropertyDescriptor(stdin, 'read');
  function readForInput(this: typeof stdin, size?: number) {
    // Readable also calls read(0) internally to prepare its buffer.
    if (size !== 0) streamForInput();
    return read.call(this, size);
  }
  const watchInput = (event: string | symbol) => {
    if (event === 'data' || event === 'readable' || event === 'keypress') streamForInput();
  };
  stdin.read = readForInput;
  stdin.on('newListener', watchInput).on('resume', streamForInput);
  // Explicit exit cannot wait on queued pipe writes. Keep stdout's normal
  // backpressure and leave any queued replay writes in their original order.
  const flushOnExit = () => {
    if (pending === undefined || position > 0) return;
    try {
      for (;;) {
        const chunk = Buffer.alloc(64 * 1024);
        const size = readSync(pending, chunk, 0, chunk.length, position);
        if (!size || !stdout.call(process.stdout, chunk.subarray(0, size))) return;
        position += size;
      }
    } catch { /* Preserve the explicit exit code if output can no longer be written. */ }
  };
  process.once('exit', flushOnExit);
  let destination: NodeJS.WriteStream = process.stderr;
  try {
    const source = await load();
    if (!isHarness(source) || (args.length === 0 && isInteractiveOnly(source.default))) destination = process.stdout;
    else if (interactiveOutput) {
      throw new Error('Use an explicit --prompt for a task Harness that writes to stdout while reading stdin during import.');
    }
    return source;
  } finally {
    hook.deregister();
    stdin.off('newListener', watchInput).off('resume', streamForInput);
    if (stdin.read === readForInput) {
      if (ownRead) Object.defineProperty(stdin, 'read', ownRead);
      else Reflect.deleteProperty(stdin, 'read');
    }
    try { await (inputReplay ?? replay(destination)); }
    finally {
      process.stdout.write = stdout;
      process.off('exit', flushOnExit);
    }
  }
}

try {
  const verifySdk = await verifyExportedSdk(filename);
  if (verifySdk) {
    const sdk = '@anyswarm/core';
    let checkingEntry = true;
    registerHooks({ resolve(specifier, context, nextResolve) {
      if (specifier !== sdk) return nextResolve(specifier, context);
      const resolved = nextResolve(specifier, checkingEntry ? { ...context, parentURL: entryUrl } : context);
      verifySdk(resolved.url);
      return resolved;
    } });
    // Use Node's ESM conditions with the same parent and fallback as the entry.
    try { import.meta.resolve(sdk); } finally { checkingEntry = false; }
  }
  const load = (): Promise<SourceModule> => import(entryUrl);
  const interactive = process.stdin.isTTY && process.stdout.isTTY && process.env.TERM !== 'dumb';
  const probeSourceOutput = modernFlags || (args.length === 0 && /\.(?:ts|mts)$/.test(filename)) ||
    (!interactive && !outputsRecords && args.length > 0);
  const source = await (probeSourceOutput ? importImplicitSource(load) : importWithDiagnostics(load, outputsRecords));
  if (isHarness(source)) {
    const diagnostics = { onSourceError(error: unknown) { console.error(error instanceof Error ? error.stack : String(error)); } };
    if (modernFlags || (!hasPrompt && !args.includes('--help') &&
      !args.some(arg => /^--mode(?:=|$)/.test(arg)) && (args.length > 0 || interactive))) {
      const { runHarnessSelection } = await import('./anyswarm-launch.js');
      const code = await runHarnessSelection(parseHarnessSelection(args, filename), process.cwd(), diagnostics);
      process.stdout.write('', () => process.exit(code));
    } else {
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
        process.exitCode = await runProjectCommand(command, process.cwd(), diagnostics);
      } else throw new TypeError('Harness arguments must use TUI, foreground or RPC options');
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.stack : String(error));
  process.exitCode = 1;
}
