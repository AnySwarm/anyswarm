import { resolve } from 'node:path';
import { frameworkErrorFields } from '../src/core/error-diagnostics.js';
import { captureHarnessSnapshot, createHarnessSession, failureCode, getHarnessExitCode, loadProjectHarness, stopHarnessTransport } from '../src/harness/project-harness.js';
import { resolveHarnessInput } from '../src/harness/project-input.js';
import { runProjectRpc } from '../src/harness/project-rpc.js';
import type { HarnessCommand, ProjectCommand } from './anyswarm-arguments.js';

import { findApplication } from './anyswarm-applications.js';
import { builtins } from './anyswarm-harnesses.js';
import { actionReport, actionRun, configuredStopTimeout, harnessLifetime, loadHarness, requestedTraceRoot, splitInput, type ActionRun } from './anyswarm-launch.js';
import { LauncherConfiguration } from './anyswarm-tui-config.js';

const MAX_QUEUED_OUTPUT_BYTES = 1_048_576;
const MAX_OUTPUT_RECORD_BYTES = 8 * 1024 * 1024;
const OUTPUT_FLUSH_TIMEOUT_MS = 5_000;

interface OutputFrame {
  data: string;
  bytes: number;
  replaceableState: boolean;
  flushed: PromiseWithResolvers<void>;
}

export async function runProjectCommand(command: ProjectCommand, launchDirectory: string,
  options: { onSourceError?: (error: unknown) => void; action?: {
    run: ActionRun; loaded: Awaited<ReturnType<typeof loadHarness>>;
  } } = {}) {
  const stdout = process.stdout.write;
  const transport = stdout.bind(process.stdout);
  const startup = new AbortController();
  let session: ReturnType<typeof createHarnessSession> | undefined;
  let signalCode: number | undefined;
  let outputFailed = false;
  let workspace = 'cwd' in command ? command.cwd : undefined;
  let trace: Promise<{ root: string; close(): Promise<void> } | undefined> | undefined;
  let unsubscribeTrace: (() => void) | undefined;
  let lastWrite: Promise<void> | undefined;
  const outputQueue: OutputFrame[] = [];
  let queuedBytes = 0;
  let flushing = false;

  const signal = (name: 'SIGINT' | 'SIGTERM') => {
    if (session) stopHarnessTransport(session, name);
    if (!session || captureHarnessSnapshot(session).stopReason === name) signalCode ??= name === 'SIGINT' ? 130 : 143;
    startup.abort();
  };
  const pipeFailed = () => {
    if (outputFailed) return;
    outputFailed = true;
    for (const frame of outputQueue.splice(0)) frame.flushed.resolve();
    queuedBytes = 0;
    if (session) stopHarnessTransport(session, 'output-failed');
    startup.abort();
  };

  async function flushOutput() {
    if (flushing) return;
    flushing = true;
    try {
      for (let frame = outputQueue.shift(); frame; frame = outputQueue.shift()) {
        queuedBytes -= frame.bytes;
        let timer: NodeJS.Timeout | undefined;
        try {
          const data = frame.data;
          await new Promise<void>((resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Output flush timed out')), OUTPUT_FLUSH_TIMEOUT_MS);
            transport(data, error => error ? reject(error) : resolve());
          });
        } catch {
          pipeFailed();
        } finally {
          clearTimeout(timer);
          frame.flushed.resolve();
        }
      }
    } finally {
      flushing = false;
    }
  }

  const write = (record: unknown, replaceableState = false): Promise<void> => {
    if (outputFailed) return Promise.resolve();
    let encoded: string;
    try {
      encoded = JSON.stringify(record);
    } catch {
      pipeFailed();
      return Promise.resolve();
    }
    const data = encoded + '\n';
    const bytes = Buffer.byteLength(data);
    const last = outputQueue.at(-1);
    const replace = replaceableState && last?.replaceableState ? last : undefined;
    const otherBytes = queuedBytes - (replace?.bytes ?? 0);
    if (bytes > MAX_OUTPUT_RECORD_BYTES ||
        (otherBytes > 0 && otherBytes + bytes > MAX_QUEUED_OUTPUT_BYTES)) {
      pipeFailed();
      return Promise.resolve();
    }
    // Only an unsent state with no intervening ordinary record can be replaced.
    const flushed = replace?.flushed ?? Promise.withResolvers<void>();
    const frame = { data, bytes, replaceableState, flushed };
    if (replace) outputQueue[outputQueue.length - 1] = frame;
    else outputQueue.push(frame);
    queuedBytes = otherBytes + bytes;
    lastWrite = flushed.promise;
    void flushOutput();
    return lastWrite;
  };
  const ignoreDiagnosticError = () => {};
  process.on('SIGINT', signal);
  process.on('SIGTERM', signal);
  process.stdout.on('error', pipeFailed);
  process.stderr.on('error', ignoreDiagnosticError);
  // Only the host's captured transport can write protocol output.
  process.stdout.write = process.stderr.write.bind(process.stderr);
  try {
    const stopped = Promise.withResolvers<never>();
    const abortStartup = () => stopped.reject(startup.signal.reason);
    startup.signal.addEventListener('abort', abortStartup, { once: true });
    const prepare = async () => {
      const loaded = options.action?.loaded ?? (command.defaults
        ? await loadHarness(launchDirectory, command.harness, options) : undefined);
      const definition = loaded?.definition ?? await loadProjectHarness(launchDirectory, command.harness, builtins, options);
      const config = { launchDirectory, configPath: command.configPath, outputRoot: command.outputRoot,
        lifetime: command.lifetime, clientCapabilities: { questions: command.mode !== 'headless' && command.interaction === 'questions' } };
      if (!command.defaults) return createHarnessSession(definition, config);
      const launcher = new LauncherConfiguration(command.harness, command.harness, launchDirectory,
        'cwd' in command ? command.cwd : undefined, command.configPath);
      let configuration = options.action?.run.configuration;
      if (!options.action) {
        await launcher.refresh();
        if (launcher.error) throw new Error(launcher.error);
        configuration = launcher.configuration;
        if (!workspace && loaded?.workspace && command.mode !== 'rpc') {
          workspace = loaded.workspace({ cwd: launcher.workspace, configuration });
        }
      }
      const lifetime = harnessLifetime(definition, command.lifetime, findApplication(command.harness)?.lifetime);
      return createHarnessSession(definition, { ...config, configPath: undefined, configuration, lifetime,
        stopTimeoutMs: configuredStopTimeout(configuration) });
    };
    try {
      session = await Promise.race([prepare(), stopped.promise]);
      startup.signal.throwIfAborted();
    } finally {
      startup.signal.removeEventListener('abort', abortStartup);
    }
    unsubscribeTrace = session.onEvent(event => {
      if (trace || event.type !== 'event') return;
      const root = requestedTraceRoot(event.event, event.runId);
      if (!root) return;
      const modulePath = '../src/trace-viewer/server.mjs';
      trace = import(modulePath).then(async ({ startTraceServer }) => {
        const viewer = await startTraceServer({ root, port: 0 });
        console.error('Live Trace URL ' + viewer.url);
        return { root, close: () => viewer.close() };
      }).catch(() => {
        console.error('Could not open the live Trace Viewer. Replay this Run from its records.');
        return undefined;
      });
    }, { initialSnapshot: false });
    const input = command.mode !== 'rpc'
      ? resolveHarnessInput({ cwd: workspace, prompt: command.prompt }, launchDirectory)
      : undefined;
    if (command.mode === 'rpc' || (command.mode === 'foreground' && (command.lifetime === 'interactive' || command.interaction === 'questions'))) {
      const code = await runProjectRpc(session, process.stdin, write, launchDirectory, input);
      await lastWrite;
      return signalCode ?? (outputFailed ? 1 : code);
    }
    const unsubscribe = command.mode === 'headless' ? session.onEvent(event => {
      if (event.type !== 'result') void write(event, event.type === 'state');
    }, { onError: pipeFailed }) : undefined;
    let result;
    try {
      await session.start(input!, { requestId: 'foreground-start' });
      result = await session.completion!;
    } finally { unsubscribe?.(); }
    await write({ type: 'result', runId: result.runId, result });
    return signalCode ?? (outputFailed ? 1 : getHarnessExitCode(session));
  } catch (error) {
    if (!startup.signal.aborted) {
      const code = failureCode(error, 'HARNESS_COMMAND_FAILED');
      await write({ type: 'error', code, ...(error instanceof Error ? { message: error.message } : {}), ...frameworkErrorFields(error) });
    }
    return signalCode ?? (outputFailed ? 1 : 2);
  } finally {
    unsubscribeTrace?.();
    const viewer = await trace;
    if (viewer) {
      await viewer.close().catch(() => {});
      console.error('Replay with anyswarm trace --root ' + JSON.stringify(viewer.root));
    }
    process.stdout.write = stdout;
    process.off('SIGINT', signal);
    process.off('SIGTERM', signal);
    process.stdout.off('error', pipeFailed);
    process.stderr.off('error', ignoreDiagnosticError);
  }
}


export async function runHarnessAction(command: Extract<HarnessCommand, { mode: 'action' }>, launchDirectory: string,
  options?: Parameters<typeof loadHarness>[2]) {
  const controller = new AbortController();
  let exitCode = 0;
  let start: { run: ActionRun; loaded: Awaited<ReturnType<typeof loadHarness>> } | undefined;
  const cancel = (signal: 'SIGINT' | 'SIGTERM') => {
    exitCode ||= signal === 'SIGINT' ? 130 : 143;
    controller.abort();
  };
  const stdout = process.stdout.write;
  process.stdout.write = process.stderr.write.bind(process.stderr);
  process.on('SIGINT', cancel).on('SIGTERM', cancel);
  try {
    const loaded = await loadHarness(launchDirectory, command.harness, options);
    const [name, args] = splitInput(command.slash.slice(1));
    const handler = loaded.actions.get(name);
    if (!handler) throw new Error('Harness has no standalone /' + name + ' action.');
    const launcher = new LauncherConfiguration(command.harness, command.harness, launchDirectory, command.cwd, command.configPath);
    await launcher.refresh();
    if (launcher.error && launcher.path) throw new Error(launcher.error);
    controller.signal.throwIfAborted();
    const result = await handler({ cwd: launcher.workspace, configuration: launcher.configuration,
      signal: controller.signal, outputRoot: command.outputRoot && resolve(launchDirectory, command.outputRoot), args });
    controller.signal.throwIfAborted();
    const run = actionRun(result);
    if (run) start = { run: { ...run, configuration: run.configuration ?? launcher.configuration }, loaded };
    else if (result !== undefined) {
      const report = actionReport(result);
      const output = report ? report.result : result;
      await new Promise<void>((done, reject) => {
        stdout.call(process.stdout, JSON.stringify(output) + '\n', undefined, error => error ? reject(error) : done());
      });
      exitCode ||= report?.exitCode ?? 0;
    }
    if (!start) return exitCode;
  } catch (error) {
    if (!exitCode) console.error(error instanceof Error ? error.message : 'Harness action failed.');
    return exitCode || 1;
  } finally {
    process.stdout.write = stdout;
    process.off('SIGINT', cancel).off('SIGTERM', cancel);
  }
  return runProjectCommand({ ...command, defaults: true, command: 'harness', mode: 'headless',
    cwd: start.run.cwd, prompt: start.run.prompt }, launchDirectory, { ...options, action: start });
}
