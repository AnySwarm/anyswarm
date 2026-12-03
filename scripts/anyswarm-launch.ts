import { createHarnessSession, loadProjectConfiguration, loadProjectHarnessModule } from '../src/harness/project-harness.js';
import { ProjectPreflightError } from '../src/harness/project-input.js';
import type { ProjectCommand } from './anyswarm-arguments.js';
import { builtins } from './anyswarm-harnesses.js';

export async function prepareProjectLaunch(command: ProjectCommand, launchDirectory: string,
  options: Parameters<typeof loadProjectHarnessModule>[3], signal: AbortSignal) {
  const { module, definition } = await loadProjectHarnessModule(launchDirectory, command.harness, builtins, options);
  signal.throwIfAborted();
  let cwd = command.mode === 'foreground' ? command.cwd : undefined;
  let configuration: unknown;
  let stopTimeoutMs: number | undefined;
  if (command.mode === 'foreground' && typeof module.resolveWorkspace === 'function') {
    configuration = await loadProjectConfiguration(launchDirectory, command.configPath);
    signal.throwIfAborted();
    if (cwd === undefined) {
      try { cwd = module.resolveWorkspace({ cwd: launchDirectory, configuration }); }
      catch { throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'Could not resolve the Harness workspace'); }
      if (typeof cwd !== 'string' || !cwd.trim()) {
        throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'The Harness workspace resolver must return a directory');
      }
    }
    const config = configuration as Record<string, unknown> | undefined;
    const timeout = config?.closeTimeoutMs ?? config?.cleanupTimeoutMs;
    if (typeof timeout === 'number' && Number.isSafeInteger(timeout) && timeout > 0) {
      stopTimeoutMs = Math.min(2_147_483_647, timeout + 5000);
    }
  }
  const session = createHarnessSession(definition, {
    launchDirectory, configuration, stopTimeoutMs,
    configPath: configuration === undefined ? command.configPath : undefined, outputRoot: command.outputRoot,
    lifetime: command.mode === 'foreground' ? 'task' : command.lifetime,
    clientCapabilities: { questions: command.mode === 'rpc' && command.interaction === 'questions' },
  });
  return { session, cwd, harnessId: definition.id };
}
