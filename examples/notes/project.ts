import { ServiceRegistry, createRuntime, getExecutorCapabilities, createSandbox, AnySwarmError, ProjectPreflightError, observeProjectRuntime, projectConfiguration,
  runInput, type SendOptions, type CreateRuntimeOptions, type Harness, type SandboxConfig } from '@anyswarm/core';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createNotes } from './notes.js';

interface Config extends Pick<CreateRuntimeOptions, 'executor' | 'connection' | 'models' | 'filePolicy'> {
  sandbox: SandboxConfig;
  image: string;
  model?: string;
  turnTimeoutMs?: number;
  closeTimeoutMs?: number;
}

const key = 'project-observation';
export const projectNotesWriterPrompt = 'Read your local project and publish one concrete, task-relevant observation in Notes. Include a relative source path and explain what you found. Publish it with swarm notes put under key project-observation, then finish.';
export const projectNotesFollowupPrompt = 'In this same reader session, read the file you wrote in the preceding turn and copy its exact bytes to the followup filename. Finish when the copy is ready.';
export const projectNotesReaderPrompt = 'Retrieve project-observation with swarm notes get. Compare the observation with the project files, use it to address the task, and write your evidence and results to the specified result file. Include the exact note text so the handoff can be checked.';

const notesHarness = {
  id: 'notes', apiVersion: 1,
  async run(context) {
    const artifact = `anyswarm-notes-${context.runId}.md`;
    const followup = `anyswarm-notes-followup-${context.runId}.md`;
    const config = await projectConfiguration<Config>(context, () => import('./config.js'));
    const { image, model = 'default', turnTimeoutMs = 30_000, closeTimeoutMs = 30_000 } = config;
    if (![turnTimeoutMs, closeTimeoutMs].every(ms => Number.isSafeInteger(ms) && ms > 0 && ms <= 2_147_483_647) ||
        typeof image !== 'string' || !image) throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'Invalid Notes image or time limit');
    let sandbox;
    try { sandbox = createSandbox(config.sandbox); }
    catch { throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'Invalid Notes sandbox configuration'); }
    const notes = createNotes();
    const services = new ServiceRegistry();
    services.register('notes', notes.service, { toolMode: 'cli' });
    const common = { image, model, writable: true };
    let observation: ReturnType<typeof observeProjectRuntime> | undefined;
    const interventions: { agentId: string; operation: string; requestId: string }[] = [];
    const blocked = new Set<string>();
    const waits = new Map<string, AbortController>();
    const assertMember = (agentId: string) => {
      if (blocked.has(agentId)) throw new AnySwarmError('MEMBER_WORK_CANCELLED', 'The owner intervened in this member’s work');
    };
    const state: { stage: string; writerId?: string; readerId?: string; handoffObserved?: boolean; artifact?: string; interventions: typeof interventions } = { stage: 'writer', interventions };
    try {
      const result = await context.runWithRuntime({ closeTimeoutMs,
        async createRuntime() {
          const runtime = await createRuntime({ sandbox, executor: config.executor, models: config.models,
            connection: config.connection, filePolicy: config.filePolicy, services, outputDir: context.outputDir, maxAgents: 2,
            profiles: {
              writer: { ...common, addedSystemPrompt: projectNotesWriterPrompt, services: { notes: ['put'] } },
              reader: { ...common, addedSystemPrompt: projectNotesReaderPrompt, services: { notes: ['get'] },
                collect: { paths: [artifact, followup], includeGit: false, maxBytes: 64 * 1024, required: true } },
            } });
          const native = getExecutorCapabilities(config.executor ?? 'pi');
          const controlEffects = (core: unknown) => ({ core, harnessEffects: { memberWork: 'cancelled', status: 'complete' } });
          const intervene = async (operation: 'interrupt' | 'stop', agentId: string, requestId: string) => {
            blocked.add(agentId);
            interventions.push({ agentId, operation, requestId });
            context.emit({ kind: 'user-intervention', agentId, operation, requestId });
            void observation?.refresh();
            try {
              const core = operation === 'interrupt' ? await runtime.interrupt(agentId, { requestId })
                : await runtime.stop(agentId, { timeoutMs: closeTimeoutMs });
              return controlEffects(core);
            } finally { waits.get(agentId)?.abort(); }
          };
          observation = observeProjectRuntime(runtime, context, () => state, {
            capabilities: {
              send: { supported: native.activeSteer, text: true, modes: ['steer'] },
              interrupt: { supported: native.queuedInputCancellation }, stop: { supported: true },
            },
            handlers: {
              send(agentId, payload, request) {
                assertMember(agentId);
                const { input, options } = payload as { input: string; options: SendOptions };
                return runtime.send(agentId, input, { ...options, mode: 'steer', wakeIfIdle: false, requestId: request.operationId });
              },
              interrupt: (agentId, _payload, request) => intervene('interrupt', agentId, request.operationId),
              stop: (agentId, _payload, request) => intervene('stop', agentId, request.operationId),
            },
            async reconcile(operation, agentId, request) {
              if (operation === 'stop') return controlEffects(await runtime.stop(agentId, { timeoutMs: closeTimeoutMs }));
              const core = await observation!.reconcile(agentId, operation, request.operationId);
              return operation === 'interrupt' ? controlEffects(core) : core;
            },
          });
          return runtime;
        },
        async run(runtime: Awaited<ReturnType<typeof createRuntime>>) {
          const { signal, initial, input } = context;
          const runMember = async (agentId: string, text: string, requestId: string) => {
            assertMember(agentId);
            const wait = new AbortController();
            waits.set(agentId, wait);
            try {
              const result = await runInput(runtime, agentId, text, { requestId, timeoutMs: turnTimeoutMs,
                signal: AbortSignal.any([signal, wait.signal]), beforeSend: () => assertMember(agentId) });
              assertMember(agentId);
              return result;
            } catch (error) { assertMember(agentId); throw error; }
            finally { waits.delete(agentId); }
          };
          signal.throwIfAborted();
          const writer = await runtime.spawn({ requestId: 'notes-writer', profile: 'writer', files: initial.files });
          signal.throwIfAborted();
          state.writerId = writer.id;
          context.markRunning();
          await runMember(writer.id, input.prompt, 'notes-write');
          const published = notes.records.get(key);
          if (published?.author !== writer.id) throw new AnySwarmError('NOTES_PUBLICATION_UNCONFIRMED', 'The writer did not publish its project observation');
          signal.throwIfAborted();
          state.stage = 'reader';
          state.handoffObserved = true;
          void observation?.refresh();
          const reader = await runtime.spawn({ requestId: 'notes-reader', profile: 'reader', files: initial.files });
          signal.throwIfAborted();
          state.readerId = reader.id;
          await runMember(reader.id, JSON.stringify({ task: input.prompt, artifact }), 'notes-read');
          if (!notes.reads.some((read: { agentId: string; key: string; found: boolean }) => read.agentId === reader.id && read.key === key && read.found)) {
            throw new AnySwarmError('NOTES_HANDOFF_UNCONFIRMED', 'The reader did not retrieve the writer’s note');
          }
          signal.throwIfAborted();
          state.stage = 'followup';
          void observation?.refresh();
          await runMember(reader.id, JSON.stringify({ task: input.prompt, instruction: projectNotesFollowupPrompt, artifact, followup }), 'notes-followup');
          signal.throwIfAborted();
          state.stage = 'verification';
          void observation?.refresh();
          const stopped = await runtime.stop(reader.id, { timeoutMs: closeTimeoutMs });
          const files = stopped.artifacts.find(path => path.endsWith('/artifacts/files'));
          if (!files || stopped.cleanup !== 'complete') throw new AnySwarmError('NOTES_EXPORT_PENDING', 'The result export is incomplete');
          const result = await readFile(join(files, artifact));
          const followupResult = await readFile(join(files, followup));
          if (!result.toString('utf8').includes(published.text) || !followupResult.equals(result)) throw new AnySwarmError('NOTES_HANDOFF_UNVERIFIED', 'The exported files do not preserve the note and the reader’s follow-up');
          state.stage = 'verified';
          state.artifact = join(files, artifact);
          void observation?.refresh();
          return { writerId: writer.id, readerId: reader.id, artifact: join(files, artifact), followup: join(files, followup), handoffVerified: true };
        },
      });
      return { ...result, acceptance: { status: 'not-run' } };
    } finally {
      observation?.close();
    }
  },
} satisfies Harness;

export default notesHarness;
