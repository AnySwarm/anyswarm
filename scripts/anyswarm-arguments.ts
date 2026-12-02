import { parseArgs } from 'node:util';

export const setupUsage = [
  'Usage: anyswarm setup [--mode existing|local] [--endpoint <url>] [--public-url <url>] [--backend pi|codex] [--backend-path <executable>] [--backend-version <version>] [--config <module>]',
  'Without --mode, reuse a saved managed local service or a configured connection. With no connection, prepare local OpenSandbox.',
  'Existing mode saves the authenticated connection. Run anyswarm doctor --smoke to verify Worker and Runtime callbacks.',
].join('\n');
const updateUsage = [
  'Usage: anyswarm update [--archive <package.tgz> --sha256 <digest>]',
  'Update this CLI to the latest stable release in its verified installation scope. Project SDK and Worker preparation are independent.',
].join('\n');
const recoverUsage = 'Usage: anyswarm recover --run-dir <directory> --config <module>';
export const doctorUsage = 'Usage: anyswarm doctor [--config <module>] [--smoke]';
const projectUsage = [
  'Usage: anyswarm --harness <module> --prompt <text> [--cwd <directory>] [--config <module>] [--output-dir <directory>] [--lifetime task|interactive] [--interaction none|questions]',
  '       anyswarm --harness <module> --mode rpc [--config <module>] [--output-dir <directory>] [--lifetime task|interactive] [--interaction none|questions]',
  'Built-in Harnesses: subagents, taskpool, peermesh, substrate, lead-worker, notes, messages',
  'Use a built-in name, an explicit TypeScript or ESM file, or a package installed from the invocation directory.',
  'An explicit interactive lifetime or questions in foreground mode uses JSONL for subsequent commands.',
  'The project directory defaults to the invocation directory. In RPC mode send cwd and prompt in the run request.',
].join('\n');
export const anyswarmUsage = [
  'Usage: anyswarm | anys                         Open the streaming TUI',
  'Usage: anys -u <harness> [prompt] [--headless | --rpc]',
  '       anys -u <harness> --cmd "/action [arguments]"',
  'Harness options: --config <module>, --cwd <directory>, --output-dir <directory>, --lifetime task|interactive',
  '       anys run <harness> [prompt]              Local source files can also accept script arguments',
  'Usage: anys eject <application> --dir <directory>',
  'Usage: anyswarm --version',
  projectUsage, setupUsage, updateUsage, doctorUsage, recoverUsage,
  'Usage: anyswarm trace --root <runs-dir> [--port 8787] [--open]',
].join('\n');

export type LocalCommand =
  | { command: 'setup'; mode?: 'existing' | 'local'; endpoint?: string; publicUrl?: string; configPath?: string; backend?: 'pi' | 'codex'; backendPath?: string; backendVersion?: string }
  | { command: 'doctor'; configPath?: string; smoke: boolean };

type HarnessOptions = {
  harness: string;
  configPath?: string;
  outputRoot?: string;
  lifetime?: 'task' | 'interactive';
  interaction?: 'none' | 'questions';
};

export type ProjectCommand = HarnessOptions & { command: 'harness'; defaults?: boolean } &
  ({ mode: 'foreground' | 'headless'; cwd?: string; prompt: string } | { mode: 'rpc' });
export type TuiCommand = Partial<HarnessOptions> & { command: 'tui'; cwd?: string; prompt?: string };
export type HarnessCommand = HarnessOptions & { command: 'use'; cwd?: string; prompt?: string } &
  ({ mode: 'auto' | 'tui' | 'headless' | 'foreground' | 'rpc' } | { mode: 'action'; slash: string });

type AnySwarmCommand = TuiCommand | HarnessCommand | { command: 'run'; entryPath: string; args: string[] } |
  { command: 'eject'; application: string; directory: string } | LocalCommand |
  { command: 'update'; archive?: string; sha256?: string } | ProjectCommand | { command: 'recover'; directory: string; configPath: string };

export function isLocalHarness(specifier: string) {
  return specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('/');
}

export function isHarnessName(specifier: string) {
  return /^(?:@[a-z0-9_.-]+\/)?[a-z0-9][a-z0-9_.-]*$/i.test(specifier);
}

function parseHarnessOptions(args: string[], allowPositionals: boolean) {
  const { values, positionals } = parseArgs({ args, allowPositionals, options: {
    use: { type: 'string', short: 'u' }, harness: { type: 'string' }, prompt: { type: 'string' },
    cwd: { type: 'string' }, mode: { type: 'string' }, config: { type: 'string' }, 'output-dir': { type: 'string' },
    lifetime: { type: 'string' }, interaction: { type: 'string' },
    headless: { type: 'boolean' }, rpc: { type: 'boolean' }, cmd: { type: 'string' },
  } });
  const { lifetime, interaction } = values;
  if ([values.use, values.harness, values.cwd, values.config, values['output-dir']].includes('') ||
      (lifetime !== undefined && lifetime !== 'task' && lifetime !== 'interactive') ||
      (interaction !== undefined && interaction !== 'none' && interaction !== 'questions')) throw new Error();
  return { values, positionals, options: { configPath: values.config, outputRoot: values['output-dir'], lifetime, interaction } as Omit<HarnessOptions, 'harness'> };
}

export function parseHarnessSelection(args: string[], selected?: string): HarnessCommand {
  const { values, positionals, options } = parseHarnessOptions(args, true);
  const harness = selected ?? values.use;
  if (!harness || values.harness !== undefined || (selected && values.use !== undefined) ||
      (positionals.length && values.prompt !== undefined)) throw new Error(anyswarmUsage);
  const prompt = values.prompt ?? (positionals.length ? positionals.join(' ') : undefined);
  if (prompt !== undefined && !prompt.trim()) throw new Error(anyswarmUsage);
  const project = { command: 'use' as const, harness, ...options, prompt, cwd: values.cwd };
  if ([values.mode, values.headless, values.rpc, values.cmd].filter(value => value !== undefined).length > 1) throw new Error(anyswarmUsage);
  const mode = values.mode ?? (values.headless ? 'headless' : values.rpc ? 'rpc' : 'auto');
  if (values.cmd !== undefined) {
    if (prompt !== undefined || !/^\/[a-z][\w-]*(?:\s|$)/i.test(values.cmd.trim())) throw new Error(anyswarmUsage);
    return { ...project, mode: 'action', slash: values.cmd.trim() };
  }
  if (mode === 'rpc' && (prompt !== undefined || values.cwd !== undefined)) throw new Error(anyswarmUsage);
  if (mode === 'auto' || mode === 'tui' || mode === 'headless' || mode === 'foreground' || mode === 'rpc') return { ...project, mode };
  throw new Error(anyswarmUsage);
}

export function parseAnySwarmCommand(args: string[], registered: Readonly<Record<string, string>> = {}): AnySwarmCommand | { help: string } {
  const [command, ...options] = args;
  if (command === undefined) return { command: 'tui' };
  if (command === '--help' && options.length === 0) return { help: anyswarmUsage };
  const usages = { run: 'Usage: anys run <harness> [prompt or source arguments]', eject: 'Usage: anys eject <application> --dir <directory>', setup: setupUsage, update: updateUsage, doctor: doctorUsage, recover: recoverUsage };
  const usage = Object.hasOwn(usages, command) ? usages[command as keyof typeof usages] : anyswarmUsage;
  if (options.length === 1 && options[0] === '--help' && Object.hasOwn(usages, command)) return { help: usage };
  try {
    if (command === 'run') {
      if (!options[0] || options[0].startsWith('-')) throw new Error();
      return isLocalHarness(options[0]) || /^[^@]+\.(?:[cm]?[jt]s)$/.test(options[0])
        ? { command, entryPath: options[0], args: options.slice(1) }
        : parseHarnessSelection(options.slice(1), options[0]);
    }
    if (command === 'eject') {
      const { values, positionals } = parseArgs({ args: options, allowPositionals: true, options: { dir: { type: 'string' } } });
      if (positionals.length === 1 && isHarnessName(positionals[0]) && !positionals[0].includes('/') && values.dir) {
        return { command, application: positionals[0], directory: values.dir };
      }
      throw new Error();
    }
    if (command === '-u' || command.startsWith('-u=') || command === '--use' || command.startsWith('--use=')) {
      return parseHarnessSelection(args);
    }
    if (command.startsWith('--')) {
      const { values, options: selection } = parseHarnessOptions(args, false);
      if (values.cmd !== undefined || values.headless !== undefined || values.rpc !== undefined || values.use !== undefined) throw new Error();
      const project = { command: 'harness' as const, harness: values.harness!, ...selection };
      if (values.mode === 'tui' || (values.mode === undefined && values.prompt === undefined)) {
        return { ...project, command: 'tui', harness: values.harness, cwd: values.cwd, prompt: values.prompt };
      }
      if (!project.harness) throw new Error();
      if (values.mode === 'rpc' && values.prompt === undefined && values.cwd === undefined) return { ...project, mode: 'rpc' };
      if ((values.mode === undefined || values.mode === 'foreground') && values.prompt?.trim()) {
        return { ...project, mode: 'foreground', cwd: values.cwd, prompt: values.prompt };
      }
    }
    if (command === 'setup') {
      const { values } = parseArgs({ args: options, options: {
        mode: { type: 'string' }, endpoint: { type: 'string' }, 'public-url': { type: 'string' }, config: { type: 'string' },
        backend: { type: 'string' }, 'backend-path': { type: 'string' }, 'backend-version': { type: 'string' },
      } });
      const { backend, mode } = values;
      if (values.config !== '' && values.endpoint !== '' && values['public-url'] !== '' &&
          (mode === undefined || mode === 'existing' || mode === 'local') &&
          (backend === undefined || backend === 'pi' || backend === 'codex') &&
          (values['backend-path'] === undefined || (backend && values['backend-path'])) &&
          (values['backend-version'] === undefined || (backend && values['backend-version']))) {
        return { command, mode, endpoint: values.endpoint, publicUrl: values['public-url'], configPath: values.config,
          backend, backendPath: values['backend-path'], backendVersion: values['backend-version'] };
      }
    }
    if (command === 'update') {
      const { values } = parseArgs({ args: options, options: { archive: { type: 'string' }, sha256: { type: 'string' } } });
      if (options.length === 0 || (values.archive && /^[a-f0-9]{64}$/i.test(values.sha256 ?? ''))) {
        return { command, archive: values.archive, sha256: values.sha256?.toLowerCase() };
      }
    }
    if (command === 'recover') {
      const { values } = parseArgs({ args: options, options: { 'run-dir': { type: 'string' }, config: { type: 'string' } } });
      if (values['run-dir'] && values.config) return { command, directory: values['run-dir'], configPath: values.config };
    }
    if (command === 'doctor') {
      const { values } = parseArgs({
        args: options, options: { config: { type: 'string' }, smoke: { type: 'boolean' } },
      });
      if (values.config !== '') return { command, configPath: values.config, smoke: values.smoke === true };
    }
    if (Object.hasOwn(registered, command)) return parseHarnessSelection(options, command);
  } catch {
    // Argument errors can contain untrusted input. Print only the command usage.
  }
  throw new Error(usage);
}
