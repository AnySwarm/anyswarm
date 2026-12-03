import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import type { HarnessEvent, HarnessResult, HarnessSession } from '../src/harness/harness-session-types.js';

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function shellPath(path: string) {
  return /^[\w./-]+$/.test(path) ? path : "'" + path.replaceAll("'", "'\\''") + "'";
}

const serviceActions = new Set(['service.register', 'service.start', 'service.restart', 'service.stop', 'service.retire']);

export function foregroundProgress(session: HarnessSession, harnessId: string, launchDirectory: string,
  outputRoot: string | undefined, write: (message: string) => Promise<void>) {
  const root = outputRoot ? resolve(launchDirectory, outputRoot)
    : resolve(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'anyswarm', 'runs');
  const report = (message: string) => write(message.replace(/[\p{Cc}\p{Cf}]/gu, character =>
    '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0')));
  const trace = (directory: string) => report('Trace  anyswarm trace --root ' + shellPath(directory));
  void report('Starting ' + harnessId);
  void trace(root);
  const agents = new Map<string, string>();
  let phase: string | undefined;
  let services: Promise<void> | undefined;
  let closed = false;
  function observe(event: HarnessEvent) {
    if (event.type === 'state' || event.type === 'snapshot') {
      if (phase !== event.state.phase) {
        phase = event.state.phase;
        if (phase === 'running') {
          void report('Harness running');
          services = session.services.list().then(async sources => {
            const names = [...new Set(sources.map(source => source.name))].sort();
            if (!closed && names.length) await report('Services available  ' + names.join(', '));
          }).catch(() => {});
        }
        if (phase === 'stopping') void report('Stopping Run and waiting for cleanup');
      }
      if (!Array.isArray(event.state.agents)) return;
      for (const item of event.state.agents) {
        const { id, profile, status } = object(item);
        if (typeof id !== 'string' || typeof profile !== 'string' || typeof status !== 'string') continue;
        const previous = agents.get(id);
        if (status === previous) continue;
        agents.set(id, status);
        const label = profile + ' [' + id.slice(0, 8) + ']';
        if (status === 'starting') void report('Agent starting  ' + label);
        if ((!previous || previous === 'starting') && (status === 'idle' || status === 'running')) {
          void report('Sandbox ready  ' + label);
        }
        if (status === 'closed') void report('Agent closed  ' + label);
      }
    }
    if (event.type !== 'event') return;
    const { kind, event: raw } = object(event.event);
    if (kind !== 'agent') return;
    const runtime = object(raw);
    if (runtime.type === 'settled' && typeof runtime.agentId === 'string') {
      void report('Agent settled  [' + runtime.agentId.slice(0, 8) + '] ' + String(runtime.outcome));
    }
    if (runtime.type !== 'management') return;
    const { operation, definition } = object(runtime.change);
    const { id, state } = object(definition);
    if (typeof operation === 'string' && serviceActions.has(operation) && typeof id === 'string' && typeof state === 'string') {
      void report('Service ' + operation.slice('service.'.length) + '  ' + id + ' (' + state + ')');
    }
  }
  return {
    observe,
    async finish(result: HarnessResult) {
      await services;
      closed = true;
      const message = result.failure?.message ?? result.reportSaveFailure?.message;
      void report('Run ' + result.outcome + '  ' + result.reason + (message ? ' (' + message + ')' : ''));
      for (const artifact of result.artifacts.slice(0, 5)) {
        const path = typeof artifact === 'string' ? artifact : object(artifact).path;
        if (typeof path === 'string') void report('Artifact  ' + path);
      }
      if (result.artifacts.length > 5) void report('Additional artifacts  ' + (result.artifacts.length - 5));
      if (result.export) void report('Export  ' + result.export.status);
      void report('Cleanup  ' + result.cleanup.status);
      if (result.reportPath) void report('Run report  ' + result.reportPath);
      const prompt = object(object(result).prompt).path;
      const recordPath = result.reportPath ?? (typeof prompt === 'string' ? prompt : undefined);
      await trace(recordPath ? dirname(dirname(recordPath)) : root);
    },
    async fail(code: string, message?: string) {
      closed = true;
      void report(code + (message ? '  ' + message : ''));
      await trace(root);
    },
  };
}
