import { parseArgs } from 'node:util';

export const setupUsage = [
  'Usage: anyswarm setup [--mode existing|local] [--endpoint <url>] [--public-url <url>] [--backend pi|codex] [--backend-path <executable>] [--config <module>]',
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
  'Use a built-in name, an explicit .mjs or ESM .js file, or a package installed from the invocation directory.',
  'An explicit interactive lifetime or questions in foreground mode uses JSONL for subsequent commands.',
  'The project directory defaults to the invocation directory. In RPC mode send cwd and prompt in the run request.',
].join('\n');
export const anyswarmUsage = [
  'Usage: anyswarm [--help]',
  'Usage: anyswarm --version',
  projectUsage, setupUsage, updateUsage, doctorUsage, recoverUsage,
  'Usage: anyswarm trace --root <runs-dir> [--port 8787] [--open]',
].join('\n');

export type LocalCommand =
  | { command: 'setup'; mode?: 'existing' | 'local'; endpoint?: string; publicUrl?: string; configPath?: string; backend?: 'pi' | 'codex'; backendPath?: string }
  | { command: 'doctor'; configPath?: string; smoke: boolean };

export type ProjectCommand = {
  command: 'harness';
  harness: string;
  configPath?: string;
  outputRoot?: string;
  lifetime?: 'task' | 'interactive';
  interaction?: 'none' | 'questions';
} & ({ mode: 'foreground'; cwd?: string; prompt: string } | { mode: 'rpc' });

type AnySwarmCommand = LocalCommand | { command: 'update'; archive?: string; sha256?: string } | ProjectCommand | { command: 'recover'; directory: string; configPath: string };

export function parseAnySwarmCommand(args: string[]): AnySwarmCommand | { help: string } {
  const [command, ...options] = args;
  if (command === undefined) return { help: anyswarmUsage };
  if (command === '--help' && options.length === 0) return { help: anyswarmUsage };
  const usages = { setup: setupUsage, update: updateUsage, doctor: doctorUsage, recover: recoverUsage };
  const usage = Object.hasOwn(usages, command) ? usages[command as keyof typeof usages] : anyswarmUsage;
  if (options.length === 1 && options[0] === '--help' && usage !== anyswarmUsage) return { help: usage };
  try {
    if (command.startsWith('--')) {
      const { values } = parseArgs({ args, options: {
        harness: { type: 'string' }, prompt: { type: 'string' }, cwd: { type: 'string' },
        mode: { type: 'string' }, config: { type: 'string' }, 'output-dir': { type: 'string' },
        lifetime: { type: 'string' }, interaction: { type: 'string' },
      } });
      if (!values.harness || values.config === '' || values['output-dir'] === '') throw new Error();
      const { lifetime, interaction } = values;
      if ((lifetime !== undefined && lifetime !== 'task' && lifetime !== 'interactive') ||
          (interaction !== undefined && interaction !== 'none' && interaction !== 'questions')) throw new Error();
      const project = { command: 'harness' as const, harness: values.harness, configPath: values.config,
        outputRoot: values['output-dir'],
        lifetime: lifetime as ProjectCommand['lifetime'], interaction: interaction as ProjectCommand['interaction'] };
      if (values.mode === 'rpc' && values.prompt === undefined && values.cwd === undefined) return { ...project, mode: 'rpc' };
      if (values.mode === undefined && values.prompt?.trim() && values.cwd !== '') {
        return { ...project, mode: 'foreground', cwd: values.cwd, prompt: values.prompt };
      }
    }
    if (command === 'setup') {
      const { values } = parseArgs({ args: options, options: {
        mode: { type: 'string' }, endpoint: { type: 'string' }, 'public-url': { type: 'string' }, config: { type: 'string' },
        backend: { type: 'string' }, 'backend-path': { type: 'string' },
      } });
      const { backend, mode } = values;
      if (values.config !== '' && values.endpoint !== '' && values['public-url'] !== '' &&
          (mode === undefined || mode === 'existing' || mode === 'local') &&
          (backend === undefined || backend === 'pi' || backend === 'codex') &&
          (values['backend-path'] === undefined || (backend && values['backend-path']))) {
        return { command, mode, endpoint: values.endpoint, publicUrl: values['public-url'], configPath: values.config,
          backend, backendPath: values['backend-path'] };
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
  } catch {
    // Argument errors can contain untrusted input. Print only the command usage.
  }
  throw new Error(usage);
}
