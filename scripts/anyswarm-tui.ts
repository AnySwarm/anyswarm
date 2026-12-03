import { randomUUID } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { Editor, CURSOR_MARKER, CombinedAutocompleteProvider, Markdown, ScrollView, TuiAltScreen, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import { createRedactor } from '../src/core/run-records.js';
import { defaultRunRoot, listLocalRuns, type LocalRun } from '../src/harness/local-runs.js';
import { createHarnessSession, getHarnessExitCode, type HarnessAnswer, type HarnessJson, type HarnessOperation,
  type HarnessResult, type HarnessSession } from '../src/harness/project-harness.js';
import { resolveHarnessInput } from '../src/harness/project-input.js';
import { isLocalHarness, type TuiCommand } from './anyswarm-arguments.js';
import { applicationAliases as aliases, findApplication, preferredTerminalLifetime, type ApplicationObservation } from './anyswarm-applications.js';
import { builtins } from './anyswarm-harnesses.js';
import { harnessLifetime, interactiveTerminal, loadHarness, splitInput } from './anyswarm-launch.js';
import { LauncherConfiguration, terminalObject } from './anyswarm-tui-config.js';
import { formatSessionError, TerminalSession, type TerminalAgent } from './anyswarm-tui-session.js';
import { AnySwarmTerminal, terminalText } from './anyswarm-tui-terminal.js';

const commands = {
  use: 'Select a Harness', status: 'Show Run, Agents and artifacts', trace: 'Open the local Trace Viewer',
  agents: 'List Agents and select a target', to: 'Send text to an Agent', target: 'Select a default Agent or main',
  stop: 'Stop an Agent or the Run', interrupt: 'Interrupt an Agent turn', approve: 'Answer yes', y: 'Answer yes',
  reject: 'Answer no', n: 'Answer no', reply: 'Answer a pending question', quit: 'Exit',
  config: 'Select a trusted configuration', doctor: 'Check the local setup', 'setup-host': 'Run platform setup with pi or codex',
  attach: 'Reconnect a background observer', retry: 'Retry an unknown receipt', help: 'Show commands',
};
const pass = (value: string) => value;
const bold = (value: string) => '\x1b[1m' + value + '\x1b[0m';
const dim = (value: string) => '\x1b[2m' + value + '\x1b[0m';
const color = (code: number) => (value: string) => process.env.NO_COLOR === undefined ? `\x1b[${code}m${value}\x1b[0m` : value;
const accent = color(36);
const warning = color(33);
const failure = color(31);
const markdownTheme = { heading: pass, link: pass, linkUrl: pass, code: pass, codeBlock: pass, codeBlockBorder: pass,
  quote: pass, quoteBorder: pass, hr: pass, listBullet: pass, bold: pass, italic: pass, strikethrough: pass, underline: pass };
const inputByteLimit = 262_144;
type Loaded = Awaited<ReturnType<typeof loadHarness>>;
type StreamEntry = { order: number; text: string; author?: string; agentId?: string; key?: string; activity?: boolean; error?: boolean };
type InstancePanel = { rows: LocalRun[]; selected?: string; detail?: LocalRun; loading?: boolean; error?: string; actionError?: string };
type RunView = {
  model: TerminalSession;
  observer?: ApplicationObservation;
  stopId: string;
  disconnecting?: Promise<void>;
  stopReason?: string;
  stopping?: Promise<HarnessResult | undefined>;
  exitCode?: number;
  resultShown?: boolean;
};

function agentName(id: string) {
  const name = id.split('/').filter(Boolean).at(-1) ?? id;
  return /^[a-f0-9]{8}(?:-[a-f0-9]+){4}$/i.test(name) ? name.slice(0, 8) : name;
}

function reportLines(result: HarnessResult) {
  const artifacts = result.artifacts.flatMap(item => {
    if (typeof item === 'string') return [item];
    const { path, destination, name } = terminalObject(item);
    return typeof path === 'string' ? [path] : typeof destination === 'string' ? [destination] :
      typeof name === 'string' ? [name] : [];
  });
  return [
    'Run ' + result.outcome + ' · ' + result.reason + ' · Cleanup ' + result.cleanup.status,
    ...(result.failure ? [result.failure.code + ' ' + result.failure.message] : []),
    ...(result.reportSaveFailure ? [result.reportSaveFailure.code + ' ' + result.reportSaveFailure.message] : []),
    ...artifacts.slice(0, 8).map(path => 'Artifact ' + path),
    ...(result.reportPath ? ['Report ' + result.reportPath] : []),
  ];
}

class ForegroundScreen extends TuiAltScreen {
  constructor(terminal: AnySwarmTerminal, private readonly renderFailed: () => void) {
    super(terminal, true, undefined, { mouse: false, copyOnSelect: false });
  }

  protected override doRender() {
    try { super.doRender(); }
    catch { this.renderFailed(); }
  }
}

class Composer extends Editor {
  label = '';

  protected override renderTopBorder(width: number, hiddenLineCount: number) {
    const label = '[' + truncateToWidth(this.label, width - 4, '…') + '] >';
    const remaining = width - visibleWidth(label);
    return accent(bold(label)) + (remaining > 0 ? ' ' + super.renderTopBorder(remaining - 1, hiddenLineCount) : '');
  }
}

class Foreground {
  private readonly done = Promise.withResolvers<number>();
  private readonly shutdown = new AbortController();
  private readonly redactor = createRedactor(Object.entries(process.env)
    .filter(([key]) => /(?:TOKEN|PASSWORD|SECRET|API_KEY)$/i.test(key)).map(([, value]) => value));
  private readonly terminal = new AnySwarmTerminal(() => this.notice('Paste exceeds 256 KiB and was discarded.'));
  private readonly tui = new ForegroundScreen(this.terminal, () => this.requestExit(1));
  private readonly editor = new Composer(this.tui, {
    borderColor: dim, selectList: { selectedPrefix: accent, selectedText: accent, description: dim, scrollInfo: dim, noMatch: pass },
  }, { paddingX: 1 });
  private readonly stream = new ScrollView({ invalidate() {}, render: () => [] }, { follow: 'end' });
  private readonly entries: { order: number; text: string }[] = [];
  private readonly formattedMessages = new Map<string, { text: string; markdown: Markdown }>();
  private terminalStarted = false;
  private closing = false;
  private work?: Promise<void>;
  private setupRunning = false;
  private launcher?: LauncherConfiguration;
  private loaded?: Loaded;
  private specifier = '';
  private run?: RunView;
  private target?: string;
  private selection?: { ids: string[]; index: number };
  private agentPanel?: { selected?: string; detail?: string };
  private instancePanel?: InstancePanel;
  private switchRequest?: { run: RunView; specifier: string; prompt: string };
  private trace?: { root: string; url: string; close(): Promise<void> };
  private traceStarting = false;
  private exitCode = 0;
  private cleanupLine?: string;

  constructor(private readonly command: TuiCommand, private readonly launchDirectory: string) {
    this.editor.onSubmit = text => {
      this.editor.setText('');
      this.invoke(() => this.submit(text.trim()));
    };
  }

  async open() {
    const originalOut = process.stdout.write;
    const originalErr = process.stderr.write;
    const signal = (name: NodeJS.Signals) => this.requestExit(name === 'SIGINT' ? 130 : name === 'SIGTERM' ? 143 : 1);
    const ended = () => this.requestExit(1);
    process.on('SIGINT', signal).on('SIGTERM', signal).on('SIGHUP', signal);
    process.stdin.on('end', ended).on('error', ended).on('close', ended);
    process.stdout.on('error', ended).on('close', ended);
    process.stderr.on('error', ended);
    const instanceRefresh = setInterval(() => { if (this.instancePanel) void this.refreshInstances(this.instancePanel); }, 2000).unref();
    let restorationError = false;
    try {
      this.tui.setFocus(this.editor);
      this.tui.setLayoutRoot({ invalidate() {}, render: width => this.render(width) });
      this.tui.addInputListener(data => {
        this.invoke(() => this.handle(data));
        return { consume: true };
      });
      this.terminal.enableRawMode();
      this.terminalStarted = true;
      this.tui.start();
      const divert: typeof process.stdout.write = (_chunk: string | Uint8Array,
        encoding?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => {
        const completed = typeof encoding === 'function' ? encoding : callback;
        if (completed) queueMicrotask(completed);
        return true;
      };
      process.stdout.write = divert;
      process.stderr.write = divert;
      this.completeCommands();
      if (this.command.harness) this.invoke(() => this.exclusive(() => this.select(this.command.harness!, this.command.prompt ?? '')));
      else this.notice('Choose a Harness with /use <name or path>. Try /help for commands.');
      return await this.done.promise;
    } catch {
      originalErr.call(process.stderr, 'The TUI could not enable terminal mode. Use --headless or --rpc.\n');
      return 2;
    } finally {
      clearInterval(instanceRefresh);
      this.shutdown.abort();
      try { this.run?.model.close(); }
      catch (error) { this.cleanupLine ??= formatSessionError(error); }
      try { if (this.terminalStarted) this.tui.stop({ preserveScreen: true }); }
      catch { restorationError = true; }
      try { this.terminal.stop(); }
      catch { restorationError = true; }
      if (this.terminalStarted) {
        try {
          if (restorationError) this.terminal.restoreDisplay();
          await this.bounded(this.terminal.drained(), 1000, 'Terminal restoration timed out.');
        } catch { restorationError = true; }
      }
      process.stdout.write = originalOut;
      process.stderr.write = originalErr;
      if (restorationError && !process.stderr.destroyed) {
        originalErr.call(process.stderr, 'anyswarm: terminal restoration could not be confirmed.\n');
      }
      const cleanupLine = this.cleanupLine;
      if (cleanupLine && !process.stdout.destroyed) {
        await this.bounded(new Promise<void>((done, reject) => originalOut.call(process.stdout,
          this.clean(cleanupLine) + '\n', undefined, error => error ? reject(error) : done())), 1000, 'Terminal output timed out.').catch(() => {});
      }
      try {
        await this.bounded(Promise.resolve().then(() => this.trace?.close()), 1000, 'Trace Viewer close timed out.');
      } catch (error) {
        if (!process.stderr.destroyed) originalErr.call(process.stderr, this.clean(formatSessionError(error)) + '\n');
      }
      process.off('SIGINT', signal).off('SIGTERM', signal).off('SIGHUP', signal);
      process.stdin.off('end', ended).off('error', ended).off('close', ended);
      process.stdout.off('error', ended).off('close', ended);
      process.stderr.off('error', ended);
    }
  }

  private async bounded<T>(work: Promise<T>, ms: number, message: string) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([work, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      })]);
    } finally { clearTimeout(timer); }
  }

  private invoke(action: () => void | Promise<void>) {
    try { void Promise.resolve(action()).catch(error => this.notice(formatSessionError(error))); }
    catch (error) { this.notice(formatSessionError(error)); }
  }

  private exclusive(action: () => Promise<void>) {
    if (this.work) throw new Error('Wait for the current Harness operation.');
    this.work = Promise.resolve().then(action).finally(() => {
      this.work = undefined;
      this.completeCommands();
      this.redraw();
    });
    return this.work;
  }

  private redraw() { if (this.terminalStarted && !this.closing) this.tui.requestRender(); }
  private clean(text: string) { return terminalText(this.redactor.text(text)); }

  private notice(text: string) {
    this.entries.push({ order: (this.run?.model.revision ?? 0) + 0.5, text: this.clean(text).slice(0, 8192) });
    if (this.entries.length > 100) this.entries.shift();
    this.redraw();
  }

  private addSecrets(configuration: unknown) {
    const config = terminalObject(configuration);
    const sandbox = terminalObject(config.sandbox);
    const connection = terminalObject(config.connection);
    this.redactor.add([sandbox.apiKey, sandbox.execdToken, connection.apiKey, connection.token,
      ...Object.values(terminalObject(config.models)).flatMap(value =>
        Object.values(terminalObject(terminalObject(terminalObject(value).upstream).headers)))]);
  }

  private completeCommands() {
    const names = new Set([...Object.keys(commands), ...aliases, ...(this.loaded?.actions.keys() ?? [])]);
    for (const name of this.inputCommands()) names.add(name);
    this.editor.setAutocompleteProvider(new CombinedAutocompleteProvider([...names].map(name => ({
      name, description: Object.hasOwn(commands, name) ? commands[name as keyof typeof commands] : undefined,
      ...(name === 'use' ? { getArgumentCompletions: (prefix: string) => Object.keys(builtins)
        .filter(id => id.startsWith(prefix)).map(id => ({ value: id, label: id })) } : {}),
    })), this.launcher?.workspace ?? this.launchDirectory));
  }

  private launchContext(launcher: LauncherConfiguration) {
    return { cwd: launcher.workspace, configuration: launcher.configuration, signal: this.shutdown.signal,
      outputRoot: this.command.outputRoot && resolve(this.launchDirectory, this.command.outputRoot) };
  }

  private async select(specifier: string, prompt: string) {
    const previous = this.run;
    if (previous) {
      if (previous.observer) await this.disconnectRun(previous);
      else if (this.running(previous)) {
        const result = await this.stop(previous, 'switch-harness');
        if (result?.cleanup.status !== 'complete') throw new Error('Cleanup is unconfirmed. See /status and /trace before switching.');
      }
      if (!previous.observer && previous.model.result?.cleanup.status === 'pending') {
        throw new Error('Cleanup is unconfirmed. See /status and /trace before switching.');
      }
      this.releaseRun(previous);
    }
    this.loaded = undefined;
    this.specifier = specifier;
    this.exitCode = 2;
    const launcher = new LauncherConfiguration(specifier, specifier, this.launchDirectory,
      this.launcher?.workspace ?? this.command.cwd, this.command.configPath, this.launcher?.selectedChoice());
    this.launcher = launcher;
    const loaded = await loadHarness(this.launchDirectory, specifier);
    this.shutdown.signal.throwIfAborted();
    this.loaded = loaded;
    await launcher.refresh();
    this.addSecrets(launcher.configuration);
    this.shutdown.signal.throwIfAborted();
    harnessLifetime(loaded.definition, this.command.lifetime, preferredTerminalLifetime(this.specifier));
    this.exitCode = 0;
    this.notice(launcher.error ?? this.modeLabel() + ' ready. Enter a prompt or use /help.');
    if (loaded.observe) {
      if (launcher.error && launcher.path) throw new Error(launcher.error);
      if (await this.attach(loaded, launcher)) {
        if (prompt) await this.sendInput(prompt);
      } else {
        this.notice('No background Session is available. Use /help to see the Harness commands.');
        if (prompt) this.editor.setText(prompt);
      }
    } else if (prompt && launcher.error) this.editor.setText(prompt);
    else if (prompt) await this.start(prompt);
  }

  private modeLabel() {
    return '/' + (isLocalHarness(this.specifier) ? this.loaded?.definition.id ?? basename(this.specifier) : this.specifier);
  }

  private bind(session: HarnessSession, observer?: ApplicationObservation) {
    let run: RunView | undefined;
    let inputCommands: readonly string[] | undefined;
    const model = new TerminalSession(session, () => {
      if (!run || run !== this.run) return;
      const current = run.model.state?.capabilities.input.commands;
      if (JSON.stringify(current) !== JSON.stringify(inputCommands)) {
        inputCommands = current;
        this.completeCommands();
      }
      this.showResult(run);
      this.redraw();
    });
    run = { model, observer, stopId: randomUUID() };
    this.run = run;
    this.showResult(run);
    return run;
  }

  private showResult(run: RunView) {
    const result = run.model.result;
    if (!result || run.resultShown) return;
    run.resultShown = true;
    run.exitCode = getHarnessExitCode(run.model.session) ?? (result.outcome === 'completed' && result.cleanup.status === 'complete' ? 0 : 1);
    for (const text of reportLines(result)) this.notice(text);
    if (!run.observer) this.cleanupLine = 'Run ' + result.outcome + ' · Cleanup ' + result.cleanup.status;
  }

  private watch(run: RunView) {
    void run.model.session.completion?.then(result => {
      run.model.result = result;
      if (run === this.run) this.showResult(run);
    }, error => { if (run === this.run) this.notice(formatSessionError(error)); });
  }

  private async attach(loaded: Loaded, launcher: LauncherConfiguration) {
    if (!loaded.observe) return false;
    const observer = await loaded.observe(this.launchContext(launcher));
    if (!observer) return false;
    try {
      this.shutdown.signal.throwIfAborted();
      this.watch(this.bind(observer.session, observer));
    } catch (error) {
      await this.disconnect(observer);
      throw error;
    }
    this.notice('Attached to background Session.');
    return true;
  }

  private async start(prompt: string) {
    const { launcher, loaded } = this;
    if (!launcher || !loaded) throw new Error('Select a working Harness with /use.');
    if (launcher.error) throw new Error(launcher.error);
    if (loaded.observe) throw new Error('Attach the background Session with /attach or use its startup commands.');
    this.shutdown.signal.throwIfAborted();
    const input = resolveHarnessInput({ cwd: launcher.workspace, prompt }, this.launchDirectory);
    if (this.run) this.releaseRun(this.run);
    const closeMs = launcher.configuration?.closeTimeoutMs ?? launcher.configuration?.cleanupTimeoutMs;
    const session = createHarnessSession(loaded.definition, {
      launchDirectory: this.launchDirectory, configuration: launcher.configuration, outputRoot: this.command.outputRoot,
      lifetime: harnessLifetime(loaded.definition, this.command.lifetime, preferredTerminalLifetime(this.specifier)),
      clientCapabilities: { questions: this.command.interaction !== 'none' },
      stopTimeoutMs: typeof closeMs === 'number' && Number.isSafeInteger(closeMs) && closeMs > 0
        ? Math.min(2_147_483_647, closeMs + 5000) : 35_000,
    });
    const run = this.bind(session);
    this.notice('[you] ' + prompt);
    try {
      await session.start(input, { requestId: randomUUID() });
      this.watch(run);
    } catch (error) {
      this.releaseRun(run);
      this.exitCode = 2;
      throw error;
    }
  }

  private releaseRun(run: RunView) {
    const lines = this.streamEntries().slice(-30).map(entry => entry.author ? '[' + entry.author + '] ' + entry.text : entry.text);
    run.model.close();
    this.run = undefined;
    this.formattedMessages.clear();
    this.cleanupLine = undefined;
    this.switchRequest = undefined;
    this.target = undefined;
    this.selection = undefined;
    this.agentPanel = undefined;
    this.instancePanel = undefined;
    this.entries.splice(0, this.entries.length, ...lines.map(text => ({ order: 0, text })));
  }

  private running(run = this.run) {
    return !!run && !run.model.result && run.model.state?.phase !== 'finished';
  }

  private disconnect(observer: ApplicationObservation) {
    return this.bounded(Promise.resolve().then(() => observer.close()), 1000, 'Observer disconnect could not be confirmed.');
  }

  private disconnectRun(run: RunView) {
    run.disconnecting ??= this.disconnect(run.observer!).catch(error => {
      run.disconnecting = undefined;
      throw error;
    });
    return run.disconnecting;
  }

  private stop(run: RunView, reason: string) {
    if (run.stopping) return run.stopping;
    this.notice('Stopping Run. Waiting for Harness cleanup.');
    const session = run.model.session;
    run.stopping = (async () => {
      run.stopReason ??= reason;
      const receipt = await session.stop({ requestId: run.stopId, reason: run.stopReason });
      if (receipt.status !== 'accepted') throw new Error('Run stop was not accepted.');
      if (run.observer) {
        this.notice('Run stop accepted by the background Session.');
        return;
      }
      if (!session.completion) throw new Error('Run completion is unavailable.');
      return session.completion;
    })().finally(() => { run.stopping = undefined; });
    return run.stopping;
  }

  private requestExit(code?: number) {
    if (this.closing) return;
    this.closing = true;
    this.shutdown.abort();
    void (async () => {
      const run = this.run;
      try {
        if (run?.observer) await this.disconnectRun(run);
        else if (run && this.running(run)) await this.stop(run, 'terminal-exit');
      } catch (error) {
        this.cleanupLine = formatSessionError(error);
        code ??= 1;
      }
      if (this.work) await this.bounded(this.work.catch(() => {}), this.setupRunning ? 45_000 : 1000, 'Harness preparation is still stopping.').catch(() => {});
      this.done.resolve(code ?? (run?.observer ? 0 : run?.exitCode ?? this.exitCode));
    })();
  }

  private async openTrace(path: string) {
    if (this.traceStarting) return;
    this.traceStarting = true;
    try {
      const run = this.run;
      const report = run?.model.result?.reportPath;
      // Owned reports live under <output-root>/<run-id>/project-run.json.
      const reportRoot = report && (run?.observer ? dirname(report) : dirname(dirname(report)));
      const directory = resolve(this.launchDirectory, path || this.command.outputRoot || reportRoot || defaultRunRoot());
      if (!path) await mkdir(directory, { recursive: true, mode: 0o700 });
      const root = await realpath(directory);
      if (this.trace?.root === root) { this.notice('Trace Viewer ' + this.trace.url); return; }
      const modulePath = '../src/trace-viewer/server.mjs';
      const { startTraceServer } = await import(modulePath) as {
        startTraceServer(options: { root: string; port: number }): Promise<{ url: string; close(): Promise<void> }>;
      };
      const viewer = await startTraceServer({ root, port: 0 });
      if (this.closing) { await viewer.close(); return; }
      const previous = this.trace;
      this.trace = { ...viewer, root };
      this.notice('Trace Viewer ' + viewer.url);
      if (previous) await this.bounded(previous.close(), 1000, 'Previous Trace Viewer close timed out.');
    } finally { this.traceStarting = false; }
  }

  private agents() {
    return this.run?.model.agents ?? new Map<string, TerminalAgent>();
  }

  private agentRows() {
    const current = this.agents();
    const roster = new Map([...(this.run?.model.agentHistory ?? []), ...current]);
    const children = new Map<string, string[]>();
    const roots: string[] = [];
    for (const [id, { parentId }] of roster) {
      if (!parentId || !roster.has(parentId)) roots.push(id);
      else children.set(parentId, [...(children.get(parentId) ?? []), id]);
    }
    const rows: { id: string; depth: number; agent: TerminalAgent; current: boolean }[] = [];
    const visited = new Set<string>();
    for (const root of [...roots, ...roster.keys()]) {
      const stack = [{ id: root, depth: 0 }];
      while (stack.length) {
        const { id, depth } = stack.pop()!;
        if (visited.has(id)) continue;
        visited.add(id);
        rows.push({ id, depth, agent: roster.get(id)!, current: current.has(id) });
        const members = children.get(id) ?? [];
        for (let index = members.length - 1; index >= 0; index--) stack.push({ id: members[index], depth: depth + 1 });
      }
    }
    return rows;
  }

  private agentId(name: string) {
    const agents = this.agents();
    if (agents.has(name)) return name;
    const matches = [...agents].filter(([id, agent]) => agentName(id) === name || id.startsWith(name) || agent.profile === name);
    if (matches.length === 1) return matches[0][0];
    throw new Error(matches.length ? 'Ambiguous Agent name. Use its full ID from /agents.' : 'Unknown Agent. Use /agents.');
  }

  private agentLine(id: string, roster = this.agents()) {
    const agent = roster.get(id);
    const capabilities = this.run?.model.state?.capabilities.agents[id];
    const available = (['send', 'interrupt', 'stop'] as const).filter(name => capabilities?.[name]?.available);
    const short = agentName(id);
    return [short === id ? id : short + ' (' + id + ')', agent?.profile, agent?.status,
      available.length ? available.join('/') : 'no controls'].filter(Boolean).join(' · ');
  }

  private agentControl(id: string, operation: Extract<HarnessOperation, 'send' | 'interrupt' | 'stop'>,
    text = '', followUp = false) {
    const model = this.requireModel();
    const capability = model.state?.capabilities.agents[id]?.[operation];
    if (!capability?.supported || !capability.available) throw new Error(capability?.reason ?? 'Agent operation unavailable.');
    const key = 'agent:' + id + ':' + operation;
    const agents = model.session.agents;
    if (operation === 'send') {
      if (!text) throw new Error('Enter a message for the Agent.');
      const mode = followUp || (capability.modes?.includes('followUp') && !capability.modes.includes('steer')) ? 'followUp' : 'steer';
      if (capability.text === false || (capability.modes && !capability.modes.includes(mode))) throw new Error('Agent does not support ' + mode + ' text.');
      this.notice('[you → @' + agentName(id) + '] ' + text);
      return this.mutate(model, key, { text, mode }, request => agents.send(id, text, { ...request, mode }));
    }
    return this.mutate(model, key, null, request => agents[operation](id, request));
  }

  private requireModel() {
    const model = this.run?.model;
    if (!model || this.run?.stopping || this.run?.disconnecting) throw new Error('No active Session.');
    if (model.subscribing) throw new Error('Wait for the Session snapshot.');
    return model;
  }

  private async mutate(model: TerminalSession, key: string, payload: unknown, send: Parameters<TerminalSession['mutate']>[2]) {
    const result = await model.mutate(key, payload, send);
    if (model !== this.run?.model) return;
    const receipt = terminalObject(result);
    const core = terminalObject(receipt.core ?? receipt.result);
    const details = [receipt.status ?? core.status, core.disposition ?? receipt.disposition, receipt.reason ?? core.reason,
      core.cleanup === 'pending' ? 'cleanup pending' : undefined].filter(value => typeof value === 'string').join(' · ');
    this.notice(key + ' · ' + (details || (result === undefined ? 'already pending' : 'received')));
    if (model.operations.get(key)?.status === 'unknown') this.notice('Receipt unknown. Use /retry to reconcile.');
  }

  private async sendInput(text: string, slash = false) {
    const model = this.run?.model;
    if (!model || this.run?.stopping || this.run?.disconnecting || model.result) throw new Error('No active Session.');
    const capability = model.state?.capabilities.input ?? (await model.session.describe()).input;
    if (model !== this.run?.model || this.run?.stopping || this.run?.disconnecting || this.closing) throw new Error('Session changed before input was submitted.');
    if (!capability.available) throw new Error(capability.reason ?? 'Harness input is unavailable.');
    let payload: HarnessJson = text;
    const schema = terminalObject(capability.schema);
    if (!slash && (schema.type === 'object' || schema.type === 'array' || schema.type === 'number' ||
        schema.type === 'integer' || schema.type === 'boolean' || schema.type === 'null')) {
      try { payload = JSON.parse(text) as HarnessJson; }
      catch { throw new Error((capability.description ?? 'Harness input') + ' · Enter a JSON ' + schema.type + '.'); }
    }
    this.notice('[you] ' + text);
    await this.mutate(model, 'input', payload, request => model.session.input(payload, request));
  }

  private questions() {
    return [...(this.run?.model.questions.values() ?? [])].filter(question =>
      question.status === 'pending' && Date.parse(question.deadline) > Date.now());
  }

  private inputCommands() {
    const names = this.run?.model.state?.capabilities.input.commands ?? this.loaded?.definition.inputDescriptor?.commands;
    return Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string' && /^\/?[a-z][\w-]*$/.test(name))
      .map(name => name.replace(/^\//, '')) : [];
  }

  private answer(command: string, args: string) {
    const pending = this.questions();
    const [first, rest] = splitInput(args);
    const confirm = command !== 'reply';
    const id = first.replace(/^#/, '');
    const requested = (confirm || rest) ? pending.find(question => question.questionId === id) : undefined;
    const namedApproval = command === 'approve' || command === 'reject';
    if (!requested && namedApproval && (!pending.length || first) &&
        (this.loaded?.actions.has(command) || this.inputCommands().includes(command))) return;
    const singleRejectionReason = command === 'reject' && pending.length === 1 && !first.startsWith('#');
    if (!requested && confirm && first && !singleRejectionReason) throw new Error('No pending confirmation with that ID.');
    const question = requested ?? (pending.length === 1 ? pending[0] : undefined);
    if (!question) {
      if (pending.length > 1) throw new Error('Choose a question by ID from the decision cards.');
      throw new Error('No pending question.');
    }
    const reply = requested ? rest : args;
    if (confirm && question.kind !== 'confirm') throw new Error('Use /reply with an option ID or text.');
    if (!confirm && question.kind === 'confirm') throw new Error('Use /y or /n for confirmation.');
    if (!confirm && (!reply || (question.kind === 'choice' && !question.options?.some(option => option.id === reply)))) {
      throw new Error('Enter an answer or use an option ID from the decision card.');
    }
    const answer: HarnessAnswer = confirm ? command === 'y' || command === 'approve' : reply;
    if (typeof answer === 'string' && question.maxAnswerBytes !== undefined &&
        Buffer.byteLength(JSON.stringify(answer)) > question.maxAnswerBytes) throw new Error('Answer exceeds the question JSON byte limit.');
    const model = this.requireModel();
    if (confirm && reply) this.notice('[you · ' + question.questionId + '] ' + reply);
    return this.mutate(model, 'question:' + question.questionId, answer, request => model.session.respond(question.questionId, answer, request));
  }

  private async submit(text: string) {
    if (!text || this.closing) return;
    if (Buffer.byteLength(text) > inputByteLimit) throw new Error('Input exceeds 256 KiB.');
    this.stream.scrollToEnd();
    this.selection = undefined;
    const [token, args] = splitInput(text);
    if (this.switchRequest && ['/y', '/n'].includes(text)) {
      const request = this.switchRequest;
      this.switchRequest = undefined;
      if (token === '/y' && request.run === this.run) await this.exclusive(() => this.select(request.specifier, request.prompt));
      else this.notice('Harness switch cancelled.');
      return;
    }
    if (token.startsWith('@')) return this.agentControl(this.agentId(token.slice(1)), 'send', args);
    if (!token.startsWith('/')) {
      if (text === 'q' && this.run?.observer) this.requestExit();
      else if (this.target) await this.agentControl(this.target, 'send', text);
      else if (this.running()) await this.sendInput(text);
      else if (this.run?.observer || this.run?.model.result?.cleanup.status === 'pending') {
        throw new Error('The previous Session needs attention. Use /status or /use.');
      } else await this.exclusive(() => this.start(text));
      return;
    }

    const name = token.slice(1);
    if (name === 'use' || aliases.some(alias => alias === name)) {
      const [specifier, prompt] = name === 'use' ? splitInput(args) : [name, args];
      if (!specifier) throw new Error('Usage: /use <Harness> [initial prompt]');
      if (this.work) throw new Error('Wait for the current Harness operation.');
      const run = this.run;
      if (run && !run.observer && this.running(run)) {
        this.switchRequest = { run, specifier, prompt };
        this.notice('Stop the foreground Run and switch to /' + specifier + '? /y to stop or /n to stay.');
      } else await this.exclusive(() => this.select(specifier, prompt));
      return;
    }

    switch (name) {
      case 'quit': this.requestExit(); return;
      case 'help': {
        const extra = [...new Set([...(this.loaded?.actions.keys() ?? []), ...this.inputCommands()])];
        this.notice(Object.keys(commands).map(command => '/' + command).join(' · ') +
          '\nModes ' + aliases.map(alias => '/' + alias).join(' · ') + ' · @agent <message>' +
          (extra.length ? '\nHarness commands ' + extra.map(name => '/' + name).join(' · ') : ''));
        return;
      }
      case 'status': {
        const model = this.run?.model;
        const roster = this.agents();
        this.notice('Run ' + (model?.state?.runId ?? 'none') + ' · ' + (model?.state?.phase ?? 'ready') +
          '\n' + [...roster.keys()].map(id => this.agentLine(id, roster)).join('\n') +
          this.questions().map(question => '\nDecision #' + question.questionId + ' · ' + question.text +
            (question.options?.length ? '\n' + question.options.map(option => option.id + ' · ' + option.label).join(' / ') : '')).join('') +
          (model?.result ? '\n' + reportLines(model.result).join('\n') : ''));
        return;
      }
      case 'trace': return this.openTrace(args);
      case 'agents': {
        const ids = [...this.agents().keys()];
        if (!ids.length) { this.notice('No Agents in the Session.'); return; }
        this.selection = { ids, index: Math.max(0, ids.indexOf(this.target ?? '')) };
        this.redraw();
        return;
      }
      case 'target':
        this.target = args === 'main' ? undefined : this.agentId(args);
        this.notice('Target ' + (this.target ? '@' + agentName(this.target) : 'main'));
        return;
      case 'to': {
        const [target, message] = splitInput(args);
        const followUp = message.startsWith('--follow-up ');
        return this.agentControl(this.agentId(target.replace(/^@/, '')), 'send', followUp ? message.slice(12).trimStart() : message, followUp);
      }
      case 'stop':
        if (args) return this.agentControl(this.agentId(args.replace(/^@/, '')), 'stop');
        if (!this.run || !this.running()) throw new Error('No active Run.');
        await this.stop(this.run, 'user-stop');
        return;
      case 'interrupt':
        if (!args) return this.interrupt();
        return this.agentControl(this.agentId(args.replace(/^@/, '')), 'interrupt');
      case 'config':
        return this.exclusive(async () => {
          if (!this.launcher || this.running()) throw new Error('Select a Harness or stop the current Run before configuring.');
          if (args === '--remember') await this.launcher.remember();
          else if (args === '--forget') await this.launcher.forget();
          else if (args) await this.launcher.select(args === '--default' ? '' : args);
          this.addSecrets(this.launcher.configuration);
          this.notice(this.launcher.error ?? 'Configuration ' + this.launcher.source +
            (this.launcher.path ? ' · ' + this.launcher.path : '') + '\n/config <path> · /config --default · /config --remember · /config --forget');
        });
      case 'doctor':
      case 'setup-host':
        return this.exclusive(async () => {
          this.setupRunning = name === 'setup-host';
          try { await this.diagnose(name, args); }
          finally { this.setupRunning = false; }
        });
      case 'attach':
        return this.exclusive(async () => {
          if (this.run || !this.loaded || !this.launcher || !await this.attach(this.loaded, this.launcher)) {
            throw new Error('No new background Session can be attached.');
          }
        });
      case 'retry': {
        const model = this.requireModel();
        const unknown = [...model.operations].filter(([, operation]) => operation.status === 'unknown');
        const key = args || (unknown.length === 1 ? unknown[0][0] : undefined);
        if (!key || !unknown.some(([id]) => id === key)) {
          throw new Error(unknown.length ? 'Usage: /retry <operation>\n' + unknown.map(([id]) => id).join('\n') : 'No unknown receipts.');
        }
        await model.retry(key);
        this.notice(key + ' · ' + model.operations.get(key)?.status);
        return;
      }
      case 'y': case 'n': case 'approve': case 'reject': case 'reply': {
        const receipt = this.answer(name, args);
        if (receipt) return receipt;
        break;
      }
    }
    const action = this.loaded?.actions.get(name);
    if (action && this.launcher) {
      return this.exclusive(async () => {
        const launcher = this.launcher!;
        if (launcher.error && launcher.path) throw new Error(launcher.error);
        const result = await action({ ...this.launchContext(launcher), args });
        if (result !== undefined) this.notice('[' + name + '] ' +
          (typeof result === 'string' ? result : JSON.stringify(this.redactor.value(result))));
        if (!this.run && this.loaded?.observe && !this.closing) {
          await launcher.refresh();
          this.addSecrets(launcher.configuration);
          await this.attach(this.loaded, launcher);
        }
      });
    }
    if (!this.running()) throw new Error('Unknown command ' + token + '. Try /help.');
    return this.sendInput(text, true);
  }

  private async diagnose(command: string, backend: string) {
    const preparing = command === 'setup-host';
    if (preparing && backend !== 'pi' && backend !== 'codex') throw new Error('Usage: /setup-host <pi|codex>');
    if (preparing && this.running()) throw new Error('Stop the current Run before running setup.');
    const launcher = this.launcher ?? new LauncherConfiguration('', '', this.launchDirectory, this.command.cwd, this.command.configPath);
    if (!this.launcher) await launcher.refresh();
    await launcher.diagnose(preparing, this.shutdown.signal, text => this.notice(text),
      backend === 'pi' || backend === 'codex' ? backend : undefined);
    const report = launcher.diagnostics;
    for (const check of report?.checks ?? []) {
      this.notice((check.ok ? 'PASS ' : 'FAIL ') + check.id + ' · ' + check.detail + (check.remedy ? ' · ' + check.remedy : ''));
    }
    if (preparing) this.addSecrets(launcher.configuration);
  }

  private interrupt() {
    if (!this.running()) { this.requestExit(); return; }
    const state = this.run?.model.state;
    const roster = this.agents();
    const candidates = Object.entries(state?.capabilities.agents ?? {})
      .filter(([, actions]) => actions.interrupt?.available).map(([id]) => id);
    const roots = candidates.filter(id => agentName(id) === 'root' || roster.get(id)?.profile === 'root');
    const id = this.target ?? (roots.length === 1 ? roots[0] : undefined) ??
      (candidates.length === 1 ? candidates[0] : undefined);
    if (!id) throw new Error('Select an Agent to interrupt with /agents, or stop the Run with /stop.');
    return this.agentControl(id, 'interrupt');
  }

  private handle(data: string) {
    if (this.closing) return;
    if (!this.switchRequest && !this.selection) {
      const empty = this.editor.getText() === '' && !this.editor.isShowingAutocomplete();
      if (matchesKey(data, 'alt+left') || (empty && matchesKey(data, 'left'))) {
        this.agentPanel = undefined;
        this.instancePanel ??= { rows: [] };
        void this.refreshInstances(this.instancePanel);
        this.redraw();
        return;
      }
      if (matchesKey(data, 'alt+right') || (empty && matchesKey(data, 'right'))) {
        this.instancePanel = undefined;
        this.agentPanel = { selected: this.target ?? this.agentRows()[0]?.id };
        this.redraw();
        return;
      }
      if (this.instancePanel) { this.handleInstancePanel(data, this.instancePanel); return; }
      if (this.agentPanel) { this.handleAgentPanel(data, this.agentPanel); return; }
    }
    if (matchesKey(data, 'ctrl+c') || matchesKey(data, 'escape')) {
      if (this.switchRequest || this.selection) {
        this.switchRequest = undefined;
        this.selection = undefined;
        this.redraw();
        return;
      }
      if (matchesKey(data, 'ctrl+c')) return this.interrupt();
    }
    const selection = this.selection;
    if (selection) {
      if (matchesKey(data, 'up') || matchesKey(data, 'down')) {
        selection.index = (selection.index + (matchesKey(data, 'up') ? -1 : 1) + selection.ids.length) % selection.ids.length;
        this.redraw();
        return;
      }
      if (matchesKey(data, 'enter')) {
        this.selection = undefined;
        this.target = this.agentId(selection.ids[selection.index]);
        this.notice('Target @' + agentName(this.target));
        return;
      }
      this.selection = undefined;
    }
    if (matchesKey(data, 'pageUp') || matchesKey(data, 'pageDown')) {
      this.stream.scrollBy(this.stream.viewportHeight * (matchesKey(data, 'pageUp') ? -1 : 1));
      return;
    }
    if (matchesKey(data, 'ctrl+end')) { this.stream.scrollToEnd(); return; }
    this.editor.handleInput(data);
    this.redraw();
  }

  private async refreshInstances(panel: InstancePanel) {
    if (panel.loading) return;
    panel.loading = true;
    try {
      panel.rows = await listLocalRuns(this.command.outputRoot && resolve(this.launchDirectory, this.command.outputRoot));
      panel.selected ??= this.run?.model.state?.runId ?? panel.rows[0]?.id;
      if (panel.detail) panel.detail = panel.rows.find(({ id }) => id === panel.detail?.id);
      panel.error = undefined;
    } catch (error) { panel.error = formatSessionError(error); }
    finally {
      panel.loading = false;
      if (this.instancePanel === panel) this.redraw();
    }
  }

  private handleInstancePanel(data: string, panel: InstancePanel) {
    const index = Math.max(0, panel.rows.findIndex(({ id }) => id === panel.selected));
    if (matchesKey(data, 'escape') || matchesKey(data, 'ctrl+c')) this.instancePanel = undefined;
    else if (matchesKey(data, 'up') || matchesKey(data, 'down')) {
      panel.selected = panel.rows[Math.max(0, Math.min(panel.rows.length - 1, index + (matchesKey(data, 'up') ? -1 : 1)))]?.id;
      panel.detail = undefined;
      panel.actionError = undefined;
    } else if (matchesKey(data, 'enter')) {
      panel.detail = panel.rows[index];
      panel.actionError = undefined;
    }
    else if (data === 'r') void this.refreshInstances(panel);
    else if (data === 'a' && panel.detail) {
      const instance = panel.detail;
      panel.actionError = undefined;
      this.invoke(async () => {
        try { await this.exclusive(() => this.connectLocalRun(instance)); }
        catch (error) { panel.actionError = formatSessionError(error); this.redraw(); }
      });
    }
    else if (data === 'v' && panel.detail?.reportPath) {
      const report = panel.detail.reportPath;
      this.instancePanel = undefined;
      this.invoke(() => this.openTrace(dirname(dirname(report))));
    }
    this.redraw();
  }

  private canConnectLocalRun(instance: LocalRun) {
    return instance.host === 'Background' && instance.state === 'running' &&
      (this.matchesSelectedObserver(instance) ||
        findApplication(instance.harness)?.available);
  }

  private matchesSelectedObserver(instance: LocalRun) {
    return this.loaded?.observe && this.loaded.definition.id === instance.harness &&
      (this.launcher?.workspace === instance.workspace || this.launcher?.workspace === instance.launchDirectory);
  }

  private async connectLocalRun(instance: LocalRun) {
    if (this.run?.model.state?.runId === instance.id) { this.instancePanel = undefined; return; }
    if (!this.canConnectLocalRun(instance)) throw new Error('This instance has no available background connection.');
    if (this.run && !this.run.observer && (this.running() || this.run.model.result?.cleanup.status === 'pending')) {
      throw new Error('Stop and confirm cleanup of the foreground Run before connecting.');
    }
    const sameSelection = this.matchesSelectedObserver(instance);
    const loaded = sameSelection ? this.loaded! : await loadHarness(this.launchDirectory, instance.harness);
    if (!loaded.observe) throw new Error('This Harness has no background connection.');
    const launcher = sameSelection ? this.launcher! : new LauncherConfiguration(instance.harness, instance.harness, this.launchDirectory,
      instance.launchDirectory ?? instance.workspace, this.command.configPath);
    if (!sameSelection) await launcher.refresh();
    if (launcher.error && launcher.path) throw new Error(launcher.error);
    this.addSecrets(launcher.configuration);
    const observer = await loaded.observe(this.launchContext(launcher));
    if (!observer) throw new Error('The background instance is unavailable.');
    try {
      this.shutdown.signal.throwIfAborted();
      const snapshot = await this.bounded(observer.session.getState(), 2000, 'Could not verify the background Run.');
      if (snapshot.runId !== instance.id || snapshot.phase !== 'running') throw new Error('The selected background Run is no longer available.');
      this.shutdown.signal.throwIfAborted();
      if (this.run) {
        if (this.run.observer) await this.disconnectRun(this.run);
        this.releaseRun(this.run);
      }
      this.shutdown.signal.throwIfAborted();
      if (!sameSelection) this.specifier = instance.harness;
      this.loaded = loaded;
      this.launcher = launcher;
      this.watch(this.bind(observer.session, observer));
      this.instancePanel = undefined;
      this.notice('Attached to background Session.');
    } catch (error) { await this.disconnect(observer); throw error; }
  }

  private handleAgentPanel(data: string, panel: NonNullable<Foreground['agentPanel']>) {
    if (matchesKey(data, 'escape') || matchesKey(data, 'ctrl+c')) this.agentPanel = undefined;
    else {
      const rows = this.agentRows();
      const index = Math.max(0, rows.findIndex(({ id }) => id === panel.selected));
      if (matchesKey(data, 'up') || matchesKey(data, 'down')) {
        panel.selected = rows[Math.max(0, Math.min(rows.length - 1, index + (matchesKey(data, 'up') ? -1 : 1)))]?.id;
        panel.detail = undefined;
      } else if (matchesKey(data, 'enter')) panel.detail = rows[index]?.id;
      else if (data === 't' && this.run?.model.state?.capabilities.agents[panel.detail ?? rows[index]?.id]?.send?.available) {
        this.target = panel.detail ?? rows[index]?.id;
        this.agentPanel = undefined;
      }
    }
    this.redraw();
  }

  private streamEntries() {
    const model = this.run?.model;
    const entries: StreamEntry[] = [...this.entries];
    for (const [key, message] of model?.messages ?? []) {
      if (message.hidden || ['toolResult', 'tool', 'system', 'developer'].includes(message.role)) continue;
      const text = [...message.blocks.entries()].sort(([a], [b]) => a - b).map(([, value]) => value).join('');
      if (text) entries.push({ order: message.order, agentId: message.agentId, key, author: agentName(message.agentId) || message.role,
        text: text.slice(-8192) + (message.truncated ? ' […]' : '') });
    }
    for (const activity of model?.activity.values() ?? []) {
      entries.push({ order: activity.order, agentId: activity.agentId, author: agentName(activity.agentId) || 'harness',
        activity: true, error: /error|fail/i.test(activity.event), text: activity.event + (activity.summary ? ' · ' + activity.summary : '') });
    }
    return entries.sort((a, b) => a.order - b.order);
  }

  private renderEntries(entries: StreamEntry[], width: number) {
    return entries.flatMap(({ author, activity, error, text, key }) => {
      const safe = this.clean(text);
      if (!author) return wrapTextWithAnsi(safe, width);
      const name = this.clean(author).replace(/\s+/g, ' ');
      if (activity) {
        const line = truncateToWidth('  ' + name + ' · ' + safe.replace(/\s+/g, ' '), width, '…');
        return [(error ? failure : dim)(line)];
      }
      let formatted = key && this.formattedMessages.get(key);
      if (!formatted || formatted.text !== safe) {
        formatted = { text: safe, markdown: new Markdown(safe, 1, 0, markdownTheme, undefined, { renderLatex: false }) };
        if (key) this.formattedMessages.set(key, formatted);
        if (this.formattedMessages.size > 96) this.formattedMessages.delete(this.formattedMessages.keys().next().value!);
      }
      return [accent(truncateToWidth(name, width, '…')),
        ...formatted.markdown.render(width).map(line => truncateToWidth(terminalText(line).trimEnd(), width, '…')), ''];
    });
  }

  private renderAgentPanel(width: number, height: number) {
    if (height <= 0) return [];
    const rows = this.agentRows();
    const panel = this.agentPanel!;
    const selected = Math.max(0, rows.findIndex(({ id }) => id === panel.selected));
    const fit = (value: string) => truncateToWidth(this.clean(value).replace(/\s+/g, ' '), width, '…');
    if (panel.detail) {
      const detail = rows.find(({ id }) => id === panel.detail);
      const lines = this.renderEntries(this.streamEntries().filter(entry => entry.agentId === panel.detail), width);
      const hint = detail && this.run?.model.state?.capabilities.agents[detail.id]?.send?.available ? 't Target · ' : '';
      return [accent(fit('Agent ' + panel.detail)), dim(fit(hint + 'Esc Back')),
        ...(detail ? [dim(fit(detail.agent.profile + ' · ' + detail.agent.status + (detail.current ? '' : ' last seen')))] : []),
        ...(lines.length ? lines.slice(-Math.max(1, height - 3)) : [dim(fit('No recent activity.'))])].slice(0, height);
    }
    const capacity = Math.max(0, height - 2);
    const start = Math.max(0, Math.min(selected - Math.floor(capacity / 2), rows.length - capacity));
    return [accent(fit('Agents in this Run · ' + rows.length)), dim(fit('↑↓ Move · Enter View · t Target · Esc Back')),
      ...rows.slice(start, start + capacity).map(({ id, depth, agent, current }, index) => {
        const latest = [...(this.run?.model.activity.values() ?? [])].findLast(activity => activity.agentId === id);
        const line = fit((index + start === selected ? '› ' : '  ') + '  '.repeat(Math.min(4, depth)) + agentName(id) +
          ' · ' + agent.status + (current ? '' : ' last seen') + (agent.profile ? ' · ' + agent.profile : '') +
          (latest ? ' · ' + (latest.summary ?? latest.event) : ''));
        return index + start === selected ? accent(line) : line;
      }), ...(rows.length ? [] : [dim(fit('No Agents in this Run.'))])].slice(0, height);
  }

  private renderInstancePanel(width: number, height: number) {
    if (height <= 0) return [];
    const panel = this.instancePanel!;
    const fit = (text: string) => truncateToWidth(this.clean(text).replace(/\s+/g, ' '), width, '…');
    if (panel.error) return [accent(fit('Local instances')), failure(fit(panel.error))].slice(0, height);
    if (panel.detail) {
      const item = panel.detail;
      return [accent(fit(item.harness + ' · Instance details')),
        accent(fit([this.canConnectLocalRun(item) ? 'a Attach' : '', item.reportPath ? 'v Trace' : '', 'Esc Back'].filter(Boolean).join(' · '))),
        ...(panel.actionError ? wrapTextWithAnsi(this.clean(panel.actionError), width).map(failure) : []),
        fit(item.host + ' · ' + item.state), fit('Workspace ' + item.workspace), fit('Run ' + item.id),
        dim(fit('Updated ' + new Date(item.updatedAt).toLocaleString())),
        ...(item.reportPath ? [dim(fit('Report ' + item.reportPath))] : [])].slice(0, height);
    }
    const selected = Math.max(0, panel.rows.findIndex(({ id }) => id === panel.selected));
    const showWorkspace = height >= 6;
    const capacity = Math.max(0, Math.floor((height - 2) / (showWorkspace ? 2 : 1)));
    const start = Math.max(0, Math.min(selected - Math.floor(capacity / 2), panel.rows.length - capacity));
    return [accent(fit('Local instances · ' + panel.rows.length)),
      dim(fit('↑↓ Select · Enter View · r Refresh · Esc Back')),
      ...panel.rows.slice(start, start + capacity).flatMap((item, index) => {
        const line = fit((index + start === selected ? '› ' : '  ') + item.harness + ' · ' + item.host + ' · ' + item.state +
          (item.id === this.run?.model.state?.runId ? ' · current' : ''));
        return [index + start === selected ? accent(line) : line,
          ...(showWorkspace ? [dim(fit('  ' + item.id.slice(0, 8) + ' · ' + item.workspace))] : [])];
      }), ...(panel.rows.length ? [] : [dim(fit(panel.loading ? 'Loading local instances…' : 'No local Run records.'))])].slice(0, height);
  }

  private render(width: number) {
    const rows = this.terminal.rows;
    if (width < 8 || rows < 5) return [truncateToWidth('anyswarm', width, '')];
    const model = this.run?.model;
    const state = model?.state;
    const pending = this.questions();
    const roster = this.agents();
    const agents = [...roster.values()].filter(agent => !['closed', 'closing', 'exited', 'stopped'].includes(agent.status));
    const counts = new Map<string, number>();
    for (const agent of agents) counts.set(agent.status, (counts.get(agent.status) ?? 0) + 1);
    const phase = model?.result ? 'finished' : state?.phase ??
      (this.run ? 'starting' : 'ready');
    const mode = this.specifier ? this.loaded?.definition.id ?? this.modeLabel().slice(1) : 'select a Harness';
    const summary = terminalObject(state?.business).summary;
    const workspace = this.launcher?.workspace ?? resolve(this.launchDirectory, this.command.cwd ?? '.');
    const routes = Object.keys(terminalObject(this.launcher?.configuration?.models));
    const fit = (line: string) => truncateToWidth(this.clean(line).replace(/\s*\n\s*/g, ' '), width, '…');
    const header = [
      bold(fit('anyswarm · ' + phase + (pending.length ? ' · ◆ ' + pending.length + ' pending' : '') +
        [...counts].map(([status, count]) => ' · ' + count + ' ' + status).join('') + (this.run?.observer ? ' · background' : ''))),
    ];
    const location = workspace.startsWith(homedir() + '/') ? '~' + workspace.slice(homedir().length) : workspace;
    const detail = typeof summary === 'string' && summary ? summary + ' · ' : '';
    if (rows >= 7) header.push(dim(fit('Harness ' + mode + ' · ' + detail + 'Workspace ' + location +
      (routes.length ? ' · Model ' + routes.join('/') : ''))));
    if (rows >= 9) header.push(dim('─'.repeat(width)));
    this.editor.label = this.clean('To ' + (this.target ? '@' + agentName(this.target) : 'Harness'))
      .replace(/\s*\n\s*/g, ' ');
    const footer = rows >= 14 ? [dim(fit(width >= 52 ? '← Local instances    → Agents    /trace Run records' : '← Local    → Agents    /trace'))] : [];
    const maxEditorRows = Math.min(Math.ceil(rows / 3), rows - header.length - 2 - footer.length);
    const [promptRule, ...input] = this.editor.render(width);
    const cursorLine = input.findIndex(line => line.includes(CURSOR_MARKER));
    const editorStart = Math.max(0, Math.min(input.length - maxEditorRows, cursorLine < 0 ? 0 : cursorLine - maxEditorRows + 1));
    const editor = input.slice(editorStart, editorStart + maxEditorRows);
    const room = rows - header.length - 1 - editor.length - footer.length;
    const cards = pending.flatMap(question => {
      const choices = question.options?.map(option => option.id + ' · ' + option.label).join(' / ');
      const help = question.kind === 'confirm' ? '/y or /n' : '/reply ' + question.questionId + ' <' +
        (question.kind === 'choice' ? 'option' : 'answer') + '>';
      return wrapTextWithAnsi(this.clean('◆ Decision #' + question.questionId + ' · ' +
        (question.agentId ?? question.sourceId) + '\n' + question.text + (choices ? '\n' + choices : '') +
        '\n' + help).slice(0, 4096), width);
    });
    const selection = this.selection;
    const selected = selection ? ['Agents · ↑/↓ select · Enter targets · Esc closes',
      ...selection.ids.slice(Math.max(0, selection.index - 2), selection.index + 3).map(id =>
        (id === selection.ids[selection.index] ? '› ' : '  ') + this.agentLine(id, roster))] : [];
    const switchHint = this.switchRequest ? ['Confirm switch with /y or /n'] : [];
    const overlay = [...switchHint, ...(selected.length ? selected : cards)].slice(0, Math.max(0, room - 1)).map(line => {
      const visible = fit(line);
      return visible.startsWith('◆') ? warning(bold(visible)) : visible;
    });
    const warnings = model?.subscribing ? ['Session snapshot pending'] :
      model?.observationLost || model?.runtimeObservationLost || model?.workerHistoryLost || model?.truncated
        ? ['Stream history may be incomplete · /trace'] : [];
    const height = Math.max(0, room - overlay.length);
    const browserOpen = this.agentPanel || this.instancePanel;
    const paneWidth = browserOpen && width >= 96 ? Math.min(48, Math.floor(width * 0.46)) : 0;
    const browser = this.instancePanel ? this.renderInstancePanel(paneWidth || width, height) :
      this.agentPanel ? this.renderAgentPanel(paneWidth || width, height) : [];
    const entries = this.streamEntries();
    let bytes = 0;
    const recent = entries.reverse().filter(entry => (bytes += entry.text.length) <= 100_000).reverse();
    const streamWidth = width - (paneWidth ? paneWidth + 3 : 0);
    const lines = browserOpen && !paneWidth ? [] :
      [...this.renderEntries(recent, streamWidth), ...warnings.map(line => warning(truncateToWidth(line, streamWidth, '…')))];
    if (!browserOpen) this.stream.updateLayout(lines.length, height, () => this.redraw());
    const streamTop = browserOpen && this.stream.isFollowingEnd
      ? Math.max(0, lines.length - height) : this.stream.scrollTop;
    const stream = lines.slice(streamTop, streamTop + height);
    const body = browserOpen && !paneWidth ? browser : paneWidth ? Array.from({ length: height }, (_, row) => {
      const leftWidth = this.instancePanel ? paneWidth : streamWidth;
      const left = (this.instancePanel ? browser : stream)[row] ?? '';
      const right = (this.instancePanel ? stream : browser)[row] ?? '';
      return left + ' '.repeat(Math.max(0, leftWidth - visibleWidth(left))) + dim(' │ ') + right;
    }) : stream;
    return [...header, ...body, ...Array<string>(height - body.length).fill(''), ...overlay, promptRule, ...editor, ...footer];
  }
}

export async function runAnySwarmTui(command: TuiCommand, launchDirectory: string) {
  if (!interactiveTerminal()) {
    console.error('The TUI needs an interactive terminal on stdin and stdout. Use anys -u H --headless or --rpc.');
    return 2;
  }
  return new Foreground(command, launchDirectory).open();
}
