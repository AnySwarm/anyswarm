import { parseArgs } from 'node:util';

export const setupUsage = [
  'Usage: anyswarm setup [--mode existing|local] [--endpoint <url>] [--public-url <url>] [--backend pi|codex] [--backend-path <executable>] [--backend-version <version>] [--config <module>]',
  'By default, prepare local OpenSandbox and reuse compatible local settings. Select --mode existing explicitly for a remote service.',
  'Existing mode saves the authenticated connection. Use anyswarm doctor --mode existing --smoke to verify that service.',
].join('\n');
const updateUsage = [
  'Usage: anyswarm update',
  'Print the update command for this installation. npm manages the installed version.',
].join('\n');
const recoverUsage = 'Usage: anyswarm recover --run-dir <directory> --config <module>';
export const doctorUsage = 'Usage: anyswarm doctor [--mode local|existing] [--config <module>] [--smoke]';
const runUsage = 'Usage: anyswarm run <entry.ts> [--cwd <dir>] [--config <module>] [--prompt <text>] [--output-dir <dir>]';
const ejectUsage = 'Usage: anyswarm eject <name> --dir <dir>';
const projectUsage = [
  'Usage: anyswarm --harness <name|module> --prompt <text> [--cwd <dir>] [--config <module>] [--output-dir <dir>]',
  '       anyswarm --harness <name|module> --mode rpc [--config <module>] [--output-dir <dir>] [--lifetime task|interactive] [--interaction none|questions]',
  'Built-in Harnesses: subagents, autoresearch, taskpool, peermesh, substrate, lead-worker, notes, messages',
].join('\n');
export const anyswarmUsage = [
  'Usage: anyswarm <command> [options]',
  '',
  'Native sessions in a trusted project',
  '  anyswarm swarm --help',
  '  Native sessions can edit the working directory. For local Codex or Pi, use --workspace worktree for a separate checkout.',
  '',
  'OpenSandbox Quickstart',
  '  anyswarm setup',
  '  anyswarm --harness subagents --prompt "Read README.md and report its heading." --output-dir ./runs',
  '  anyswarm trace --root ./runs',
  '',
  'Configure your model endpoint before running a model-backed Harness.',
  '',
  '  swarm                     Manage local or isolated agent sessions',
  '  setup / doctor [--smoke]   Prepare and verify OpenSandbox execution',
  '  update                    Show the npm upgrade command',
  '  run <entry.ts>             Run an editable Harness',
  '  --harness <name|module>    Run a Harness or use --mode rpc for JSONL',
  '  eject <name> --dir <dir>   Export editable source and its pinned SDK',
  '  trace / recover           Inspect Run records or recover pending cleanup',
  '',
  'Run a command with --help for options. Use --version for the installed version.',
].join('\n');

export type LocalCommand =
  | { command: 'setup'; mode?: 'existing' | 'local'; endpoint?: string; publicUrl?: string; configPath?: string; backend?: 'pi' | 'codex'; backendPath?: string; backendVersion?: string }
  | { command: 'doctor'; mode?: 'existing' | 'local'; configPath?: string; smoke: boolean };

type HarnessOptions = {
  harness: string;
  configPath?: string;
  outputRoot?: string;
  lifetime?: 'task' | 'interactive';
  interaction?: 'none' | 'questions';
};

export type ProjectCommand = HarnessOptions & { command: 'harness' } &
  ({ mode: 'foreground'; cwd?: string; prompt: string } | { mode: 'rpc' });

type AnySwarmCommand = { command: 'run'; entryPath: string; args: string[] } |
  { command: 'eject'; application: string; directory: string } | LocalCommand |
  { command: 'update' } | ProjectCommand | { command: 'recover'; directory: string; configPath: string };

export function parseProjectCommand(args: string[], source?: string): ProjectCommand {
  const { values } = parseArgs({ args, options: {
    harness: { type: 'string' },
    prompt: { type: 'string' }, cwd: { type: 'string' }, mode: { type: 'string' },
    config: { type: 'string' }, 'output-dir': { type: 'string' },
    lifetime: { type: 'string' }, interaction: { type: 'string' },
  } });
  const { lifetime, interaction, mode, cwd } = values;
  const harness = source ?? values.harness;
  if ((source && values.harness !== undefined) || !harness?.trim() || [cwd, values.config, values['output-dir']].includes('') ||
      (lifetime !== undefined && lifetime !== 'task' && lifetime !== 'interactive') ||
      (interaction !== undefined && interaction !== 'none' && interaction !== 'questions')) throw new Error();
  const project: HarnessOptions & { command: 'harness' } = { command: 'harness', harness, configPath: values.config, outputRoot: values['output-dir'], lifetime, interaction };
  if (mode === 'rpc' && values.prompt === undefined && cwd === undefined) return { ...project, mode };
  const prompt = values.prompt ?? (source ? 'Run this Harness.' : undefined);
  if ((mode === undefined || mode === 'foreground') && prompt?.trim() && lifetime !== 'interactive' && interaction !== 'questions') {
    return { ...project, mode: 'foreground', cwd, prompt };
  }
  throw new Error();
}

export function parseSourceHarnessCommand(args: string[], entry: string) {
  try { return parseProjectCommand(args, entry); }
  catch { throw new Error(runUsage); }
}

export function parseAnySwarmCommand(args: string[]): AnySwarmCommand | { help: string } {
  const [command, ...options] = args;
  if (command === undefined || (command === '--help' && options.length === 0)) return { help: anyswarmUsage };
  if ((command === '--harness' || command.startsWith('--harness=')) && options.at(-1) === '--help' &&
      (options.length === 1 || (command === '--harness' && options.length === 2))) return { help: projectUsage };
  const usages = { run: runUsage, eject: ejectUsage, setup: setupUsage, update: updateUsage, doctor: doctorUsage, recover: recoverUsage };
  const usage = Object.hasOwn(usages, command) ? usages[command as keyof typeof usages]
    : args.some(arg => /^--harness(?:=|$)/.test(arg)) ? projectUsage : anyswarmUsage;
  if (options.length === 1 && options[0] === '--help' && Object.hasOwn(usages, command)) return { help: usage };
  try {
    if (command === 'run') {
      if (!options[0] || options[0].startsWith('-') || !/\.[cm]?[jt]s$/.test(options[0])) throw new Error();
      return { command, entryPath: options[0], args: options.slice(1) };
    }
    if (command === 'eject') {
      const { values, positionals } = parseArgs({ args: options, allowPositionals: true, options: { dir: { type: 'string' } } });
      if (positionals.length === 1 && /^[a-z0-9][a-z0-9_.-]*$/i.test(positionals[0]) && values.dir) {
        return { command, application: positionals[0], directory: values.dir };
      }
      throw new Error();
    }
    if (command.startsWith('--')) return parseProjectCommand(args);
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
    if (command === 'update' && options.length === 0) return { command };
    if (command === 'recover') {
      const { values } = parseArgs({ args: options, options: { 'run-dir': { type: 'string' }, config: { type: 'string' } } });
      if (values['run-dir'] && values.config) return { command, directory: values['run-dir'], configPath: values.config };
    }
    if (command === 'doctor') {
      const { values } = parseArgs({
        args: options, options: { config: { type: 'string' }, smoke: { type: 'boolean' }, mode: { type: 'string' } },
      });
      const { mode } = values;
      if (values.config !== '' && (mode === undefined || mode === 'existing' || mode === 'local')) {
        return { command, mode, configPath: values.config, smoke: values.smoke === true };
      }
    }
  } catch {
    // Argument errors can contain untrusted input. Print only the command usage.
  }
  throw new Error(usage);
}
