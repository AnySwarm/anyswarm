import { randomUUID } from 'node:crypto';
import {
  createRuntime, recoverRuntime, runInput, ServiceRegistry, inProcessService,
  type AgentInfo, type FileTree, type JsonValue, type Runtime,
} from '@anyswarm/core';
import { defaults, runtimeOptions } from './config.js';
import { reviewerPrompt, routerPrompt, workerPrompt } from './prompts.js';
import type { WorkBackend } from './coordinator.js';

export function personalRuntime(outputDir: string, status: () => JsonValue) {
  const { image, options } = runtimeOptions(outputDir);
  const services = new ServiceRegistry();
  services.register('personal', inProcessService({
    description: 'Bounded work, source and delivery status for the local owner.',
    operations: {
      status: {
        description: 'Read status', sideEffect: 'read', idempotent: true,
        inputSchema: { type: 'object', additionalProperties: false }, outputSchema: { type: 'object' },
      },
    },
  }, { status }, {
    readState: () => ({
      state: status(), capturedAt: new Date().toISOString(),
      presentation: {
        summary: [{ label: 'Repository', path: '/repository' }, { label: 'Source', path: '/source/state' }],
        tables: [{ title: 'Recent work events', path: '/events', columns: [
          { label: 'Work', path: '/job' }, { label: 'Thread', path: '/thread' },
          { label: 'Queue', path: '/state' }, { label: 'Result', path: '/result' },
          { label: 'Reply', path: '/reply' }, { label: 'Problem', path: '/problem' },
        ] }],
      },
    }),
  }));
  const profile = (prompt: string, tools: string[], writable = false) => ({
    addedSystemPrompt: prompt, image, model: 'default', writable, tools, services: {},
  });
  const config = { ...options, services, maxAgents: defaults.maxWork * 2, profiles: {
    router: profile(routerPrompt, []),
    worker: profile(workerPrompt, ['read', 'edit', 'write'], true),
    reviewer: profile(reviewerPrompt, ['read']),
  } };
  return {
    durable: Boolean(options.persistence),
    create: () => createRuntime(config),
    async recover(runDirectory: string) {
      if (!options.persistence) return { cleanup: 'pending', reason: 'Set the original durable callback configuration to recover resources.' };
      const runtime = await recoverRuntime({ ...config, runDirectory, cleanupOnly: true });
      return runtime.close({ timeoutMs: 30_000 });
    },
  };
}

export function memberBackend(runtime: Runtime, members: Map<string, string>): WorkBackend {
  const seed = (files: Record<string, string>): FileTree =>
    Object.fromEntries(Object.entries(files).map(([path, data]) => [path, { encoding: 'utf8', data }]));
  return {
    async open(entry, signal) {
      const spawned = new Set<string>();
      async function spawn(profile: string, files?: FileTree, parentId?: string) {
        signal.throwIfAborted();
        const agent = await runtime.spawn({ profile, files, parentId, requestId: randomUUID() });
        spawned.add(agent.id);
        members.set(agent.id, entry.job.id);
        return agent;
      }
      async function closeMember(id: string) {
        const receipt = await runtime.stop(id, { timeoutMs: 15_000 });
        if (receipt.cleanup === 'complete') {
          spawned.delete(id);
          members.delete(id);
        }
      }
      async function turn(agent: AgentInfo, input: unknown, turnSignal = signal) {
        signal.throwIfAborted();
        const result = await runInput(runtime, agent.id, JSON.stringify(input), {
          requestId: randomUUID(), signal: turnSignal, timeoutMs: 180_000,
        });
        return result.settled.output ?? (await runtime.get(agent.id)).latestOutput ?? '';
      }
      const router = await spawn('router');
      return {
        route: input => turn(router, input),
        async start(role, text, files) {
          const worker = await spawn(role, seed(files), router.id);
          const controller = new AbortController();
          const turnSignal = AbortSignal.any([signal, controller.signal]);
          let settled = false;
          const result = (async () => {
            try {
              const summary = await turn(worker, { assignment: text, allowedPaths: Object.keys(files) }, turnSignal);
              turnSignal.throwIfAborted();
              if (role === 'reviewer') return { summary };
              const view = await runtime.files.snapshot(worker.id, {
                requestId: randomUUID(), paths: Object.keys(files), maxBytes: defaults.fileBytes * Object.keys(files).length,
              });
              turnSignal.throwIfAborted();
              const exported = Object.fromEntries(Object.keys(files).map(path => {
                const file = view.files[path];
                if (!file || file.mode === 0o755) throw new Error('Worker changed an approved file type or removed it.');
                const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.from(file.data, file.encoding));
                if (text.includes('\0')) throw new Error('Worker output was not text.');
                return [path, text];
              }));
              return { summary, files: exported };
            } finally { settled = true; await closeMember(worker.id); }
          })();
          // A Router may decide to stop without ever waiting for this member.
          void result.catch(() => {});
          return {
            id: worker.id, result,
            async steer(text) {
              if (settled) return 'settled';
              try {
                const receipt = await runtime.send(worker.id, text, { mode: 'steer', wakeIfIdle: false, requestId: randomUUID() });
                return receipt.status === 'accepted' ? receipt.disposition : receipt.status;
              } catch { return 'unavailable'; }
            },
            async stop() {
              controller.abort();
              await result.catch(() => {});
              return spawned.has(worker.id) ? 'cleanup_pending' : 'stopped';
            },
          };
        },
        async close() {
          await Promise.allSettled([...spawned].reverse().map(closeMember));
        },
      };
    },
  };
}
