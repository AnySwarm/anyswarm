import { loadProjectHarnessModule, type Harness, type HarnessLifetime } from '../src/harness/project-harness.js';
import { basename, isAbsolute, resolve } from 'node:path';
import type { HarnessCommand } from './anyswarm-arguments.js';
import { findApplication, type ApplicationObservation } from './anyswarm-applications.js';
import { builtins } from './anyswarm-harnesses.js';

export type LaunchContext = {
  cwd: string;
  configuration?: unknown;
  signal: AbortSignal;
  outputRoot?: string;
  progress?: (message: string) => void;
};
export type ActionRun = {
  kind: 'start-run';
  cwd: string;
  prompt: string;
  configuration?: Record<string, unknown>;
};

export function actionRun(value: unknown): ActionRun | undefined {
  if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'start-run') return;
  const run = value as ActionRun;
  if (typeof run.cwd !== 'string' || !run.cwd || typeof run.prompt !== 'string' || !run.prompt.trim()) {
    throw new Error('A standalone action must supply a workspace and prompt to start a Run.');
  }
  return run;
}

export function actionReport(value: unknown): { exitCode: number; result: unknown } | undefined {
  if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'action-report') return;
  if (!('result' in value) || !('exitCode' in value) || typeof value.exitCode !== 'number' ||
      !Number.isSafeInteger(value.exitCode) || value.exitCode < 0 || value.exitCode > 125) {
    throw new Error('An action report must supply a result and an exit code from 0 to 125.');
  }
  return { exitCode: value.exitCode, result: value.result };
}

export function configuredStopTimeout(configuration: Record<string, unknown> | undefined) {
  const ms = configuration?.closeTimeoutMs ?? configuration?.cleanupTimeoutMs;
  return typeof ms === 'number' && Number.isSafeInteger(ms) && ms > 0 ? Math.min(2_147_483_647, ms + 5000) : undefined;
}

export function requestedTraceRoot(value: unknown, runId: string | null) {
  if (!runId || !value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'trace.request' ||
      !('runDirectory' in value) || typeof value.runDirectory !== 'string' || !isAbsolute(value.runDirectory) ||
      basename(value.runDirectory) !== runId) return;
  return value.runDirectory;
}

type SlashAction = (options: LaunchContext & { args: string }) => unknown | Promise<unknown>;

export async function loadHarness(launchDirectory: string, specifier: string,
  options?: Parameters<typeof loadProjectHarnessModule>[3]) {
  const application = findApplication(specifier);
  if (application && !application.available) throw new Error(application.title + ' is not included in this SDK build.');
  const { module, definition } = await loadProjectHarnessModule(launchDirectory, specifier, builtins, options);
  const observe = typeof module.observe === 'function'
    ? module.observe as (options: LaunchContext) => Promise<ApplicationObservation | undefined>
    : undefined;
  const actions = new Map<string, SlashAction>();
  if (module.slashActions && typeof module.slashActions === 'object') {
    for (const [name, handler] of Object.entries(module.slashActions)) {
      if (!/^[a-z][\w-]*$/.test(name) || typeof handler !== 'function') {
        throw new Error('Harness slashActions must map command names to functions.');
      }
      actions.set(name, handler as SlashAction);
    }
  }
  const workspace = typeof module.resolveWorkspace === 'function'
    ? module.resolveWorkspace as (options: Pick<LaunchContext, 'cwd' | 'configuration'>) => string
    : undefined;
  return { definition, observe, actions, workspace };
}

export function harnessLifetime(harness: Harness, requested?: HarnessLifetime, preferred?: HarnessLifetime): HarnessLifetime {
  const supported = harness.lifetimes ?? ['task'];
  const lifetime = requested ?? (preferred && supported.includes(preferred) ? preferred : supported[0]);
  if (!supported.includes(lifetime)) throw new Error('This Harness does not support the requested lifetime.');
  return lifetime;
}

export function splitInput(text: string): [string, string] {
  const end = text.search(/\s/);
  return end < 0 ? [text, ''] : [text.slice(0, end), text.slice(end).trimStart()];
}

export function interactiveTerminal() {
  return process.stdin.isTTY && process.stdout.isTTY && process.env.TERM !== 'dumb';
}

export async function runHarnessSelection(command: HarnessCommand, launchDirectory: string,
  options?: Parameters<typeof loadProjectHarnessModule>[3]) {
  if (command.mode === 'action') {
    const { runHarnessAction } = await import('./anyswarm-project.js');
    return runHarnessAction(command, launchDirectory, options);
  }
  const mode = command.mode === 'auto' ? (interactiveTerminal() ? 'tui' : 'headless') : command.mode;
  if (mode === 'tui') {
    const { runAnySwarmTui } = await import('./anyswarm-tui.js');
    return runAnySwarmTui({ ...command, command: 'tui' }, launchDirectory);
  }
  const { runProjectCommand } = await import('./anyswarm-project.js');
  const project = { ...command, command: 'harness' as const, defaults: true };
  if (mode === 'rpc') return runProjectCommand({ ...project, mode }, launchDirectory, options);
  return runProjectCommand({ ...project, mode, cwd: command.cwd && resolve(launchDirectory, command.cwd),
    prompt: command.prompt ?? 'Run this Harness.' }, launchDirectory, options);
}
