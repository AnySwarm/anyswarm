import { resolve } from 'node:path';
import { loadAnySwarmConfig } from '../src/core/sandbox/sandbox-connection.js';
import { createHarnessSession, loadProjectHarnessModule } from '../src/harness/project-harness.js';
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
    if (command.configPath) configuration = await loadAnySwarmConfig(resolve(launchDirectory, command.configPath));
    signal.throwIfAborted();
    if (cwd === undefined) cwd = module.resolveWorkspace({ cwd: launchDirectory, configuration });
    const config = configuration as Record<string, unknown> | undefined;
    const timeout = config?.closeTimeoutMs ?? config?.cleanupTimeoutMs;
    if (typeof timeout === 'number' && Number.isSafeInteger(timeout) && timeout > 0) {
      stopTimeoutMs = Math.min(2_147_483_647, timeout + 5000);
    }
  }
  const session = createHarnessSession(definition, {
    launchDirectory, configuration, stopTimeoutMs, configPath: command.configPath, outputRoot: command.outputRoot,
    lifetime: command.mode === 'foreground' ? 'task' : command.lifetime,
    clientCapabilities: { questions: command.mode === 'rpc' && command.interaction === 'questions' },
  });
  return { session, cwd, harnessId: definition.id };
}
