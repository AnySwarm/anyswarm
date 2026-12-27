import { accessSync, constants } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Executor } from '../contracts/ports.js';
import { failure } from '../contracts/commands.js';
import { processExecutor, type ProcessOptions } from '../process/index.js';

export interface CodexSessionOptions extends Pick<ProcessOptions, 'root' | 'graceMs' | 'stopMs' | 'maxBytes'> {
  /** The destination must grant append. Each successful turn publishes one string. */
  medium: string;
  topic: string;
  /** Absolute path to a trusted Codex executable. By default use codex from PATH. */
  binary?: string;
  /** Private Codex configuration and history directory. Its retention is independent of the lease. */
  codexHome?: string;
  model?: string;
  instructions?: string;
}

function executable(path: string) {
  if (!isAbsolute(path)) return false;
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * One Codex thread per Agent. A new supervised app-server resumes that thread
 * on each subsequent activation. No standalone session scheduler or auto-retry.
 * Uses the configured Codex provider, outside the Host's model gateway.
 */
export function codexSessionExecutor(options: CodexSessionOptions): Executor {
  const { medium, topic, instructions, model, codexHome = process.env.CODEX_HOME } = options;
  if (!medium || !topic || (codexHome !== undefined && !isAbsolute(codexHome))) throw failure('INVALID');
  const binary = options.binary ?? (process.env.PATH ?? '').split(delimiter)
    .map(dir => join(dir, 'codex')).find(executable);
  if (!binary || !executable(binary)) throw failure('UNAVAILABLE');

  const env: Record<string, string> = {
    ANYSWARM_CODEX_SETTINGS: JSON.stringify({ binary, medium, topic, instructions, model }),
  };
  if (codexHome) env.CODEX_HOME = codexHome;
  for (const key of ['HOME', 'PATH']) {
    if (process.env[key]) env[key] = process.env[key]!;
  }
  const adapter = processExecutor({
    root: options.root,
    command: process.execPath,
    args: [fileURLToPath(new URL('./worker.js', import.meta.url))],
    env,
    graceMs: options.graceMs,
    stopMs: options.stopMs,
    maxBytes: options.maxBytes,
    maxCalls: 4, // changes, lookup, invoke, ack
  });
  // A provider may have accepted a turn even if the app-server or Host died.
  return { ...adapter, nonRecoverable: true };
}
