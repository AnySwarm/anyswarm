import { createHash, randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { AnySwarmError, ProjectPreflightError, ServiceRegistry, createRuntime, createSandbox,
  getExecutorCapabilities, inProcessService, observeProjectRuntime, projectConfiguration, resolveFilePolicy, runInput,
  type CompleteFileDigest, type CreateRuntimeOptions, type FileBudget, type FileTree, type Harness,
  type HarnessJson, type JsonValue, type Runtime, type SandboxConfig, type SendOptions, type ServiceRequest } from '@anyswarm/core';
import { prepareCodeCandidate, selectEditorFiles } from './candidate.js';
import { codeCheckQuestion, codeCliHint, codeEditorPrompt, codePriorTurnInput, codeRootPrompt } from './prompts.js';
import { suggestedCheck, verifyCodeCandidate, writeCodeDiff } from './verification.js';
import { applyCodeChanges } from './worktree.js';

type Config = Pick<CreateRuntimeOptions, 'models' | 'connection' | 'executor' | 'filePolicy'> & {
  sandbox: SandboxConfig; image: string; model?: string; maxEditors?: 1 | 2;
  workTimeoutMs?: number; closeTimeoutMs?: number; checkTimeoutMs?: number;
  check?: readonly string[] | false;
};
type Editor = { id: string; digest: CompleteFileDigest; reusable: boolean; retainedBytes: number };
type Edit = { agentId: string; status: 'completed'; files: FileTree; output: string } |
  { agentId: string | null; status: 'interrupted' | 'failed'; reason: string };
type Capture = Parameters<Harness['run']>[0]['initial'];
type Turn = { number: number; baseline: Capture; controller: AbortController; participants: Set<string>;
  excluded: Set<string>; applying: boolean; editors?: Promise<Edit[]>; sent: number; received: number };
type TurnResult = Record<string, unknown> & { outcome: string; turn: number; reason?: string;
  paths?: readonly string[]; applied?: { status: string; paths: readonly string[] };
  verification?: { status: string; command: readonly string[] | null; exitCode: number | null; output: string };
  diff?: string | null; candidateDiff?: string | null; diffPreview?: string | null };

const stages: Readonly<Record<string, string>> = {
  capture: 'Reading the current project', ready: 'Ready for a task', 'root-planning': 'Root is planning',
  editing: 'Editors are working', 'root-review': 'Root is reviewing', integration: 'Combining editor changes',
  verification: 'Running project checks', writeback: 'Writing changes to the project', closing: 'Cleaning up the team',
};
const outcomes: Readonly<Record<string, string>> = {
  applied: 'Changes applied', partial: 'Partial changes applied', interrupted: 'Turn interrupted', conflict: 'Worktree conflict',
  'check-failed': 'Project check failed', failed: 'Turn failed', incomplete: 'Turn incomplete',
  'recovery-required': 'Worktree recovery required', 'writeback-unconfirmed': 'Changes written with unconfirmed final verification',
};

const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value));
const errorCode = (error: unknown) => (error as { code?: string })?.code ?? 'CODE_TURN_FAILED';
const textSchema = { type: 'string', minLength: 1, maxLength: 65_536 } as const;
const output = (text: string | undefined) => (text ?? '').slice(-8192);
const treeBytes = (files: FileTree) => Object.values(files).reduce((total, file) => total + Buffer.byteLength(file.data, file.encoding), 0);

function inputBudget(policy: ReturnType<typeof resolveFilePolicy>): FileBudget {
  const stages = [policy.initial, policy.snapshot, policy.replace];
  const max = (key: keyof FileBudget) => Math.max(...stages.map(stage => stage[key]));
  return { maxBytes: max('maxBytes'), maxFileBytes: max('maxFileBytes'), maxFiles: max('maxFiles'),
    maxEntries: max('maxEntries'), timeoutMs: max('timeoutMs') };
}

const harness: Harness = {
  apiVersion: 1, id: 'code', lifetimes: ['interactive', 'task'], input: true, questions: true,
  inputDescriptor: { description: 'Enter a coding request or use /diff to inspect the last turn.', schema: textSchema, commands: ['diff'] },
  async run(context) {
    const config = await projectConfiguration<Config>(context, () => import('./config.js'));
    const { model = 'default', maxEditors = 2, workTimeoutMs = 300_000, closeTimeoutMs = 30_000, checkTimeoutMs = 120_000 } = config;
    if (![1, 2].includes(maxEditors) || ![workTimeoutMs, closeTimeoutMs, checkTimeoutMs]
      .every(value => Number.isSafeInteger(value) && value >= 1 && value <= 3_600_000) ||
      (config.check !== undefined && config.check !== false && (!Array.isArray(config.check) || !config.check.length ||
        !config.check.every(arg => typeof arg === 'string' && arg.length && !arg.includes('\0'))))) {
      throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'Use one or two Code editors, finite timeouts, and an argv verification command');
    }
    const sandbox = createSandbox(config.sandbox);
    const filePolicy = resolveFilePolicy(config.filePolicy);
    const bounds = inputBudget(filePolicy);
    const candidateBudget = { ...filePolicy.initial, maxBytes: Math.min(filePolicy.initial.maxBytes, filePolicy.controllerSpoolBytes) };
    const services = new ServiceRegistry();
    const native = getExecutorCapabilities(config.executor ?? 'pi');
    const toolMode = (typeof config.executor === 'string' ? config.executor : config.executor?.kind ?? 'pi') === 'pi' ? 'direct' : 'cli';
    const rolePrompt = (prompt: string) => toolMode === 'cli' ? `${prompt}\n${codeCliHint}` : prompt;
    let phase = 'starting';
    let rootId: string | undefined;
    let rootStopped = false;
    let primary: Editor | undefined;
    let active: Turn | undefined;
    let turnController: AbortController | undefined;
    let number = 0;
    let queued = context.input.prompt;
    let wake = Promise.withResolvers<void>();
    let runtime: Runtime;
    let observation: ReturnType<typeof observeProjectRuntime> | undefined;
    const history: TurnResult[] = [];
    let previousTurn: string | undefined;
    const artifacts: HarnessJson[] = [];
    const stopping = new AbortController();
    const closed = AbortSignal.any([context.signal, stopping.signal]);
    const progress = () => json({ stage: phase, cwd: context.input.cwd, rootId: rootId ?? null,
      editorId: primary?.id ?? null, turn: number, filesSentBytes: active?.sent ?? 0, filesReceivedBytes: active?.received ?? 0,
      result: history.at(-1) ?? null });
    const stage = (name: string) => {
      if (phase === name) return;
      phase = name;
      context.updateStatus({ business: progress() });
      context.emit({ kind: 'code-progress', summary: stages[name] ?? name });
    };
    const turnPaths = (value: TurnResult) => value.applied?.paths ?? value.paths ?? [];
    const record = (value: TurnResult) => {
      history.push(value);
      const check = value.verification;
      const paths = turnPaths(value);
      previousTurn = JSON.stringify({ turn: value.turn, outcome: value.outcome, reason: value.reason,
        paths: paths.slice(0, 15).map(path => path.slice(0, 180)),
        verification: check && { status: check.status, command: check.command?.join(' ').slice(0, 512),
          exitCode: check.exitCode, output: check.status === 'passed' ? undefined : check.output.slice(-1600) } });
      const outcome = value.outcome === 'applied' && paths.length === 0 ? 'Task completed with no file changes' : outcomes[value.outcome] ?? value.outcome;
      context.emit(json({ kind: 'code-turn', ...value, summary: [`Turn ${value.turn} · ${outcome}`, value.reason].filter(Boolean).join(' · ') }));
      if (paths.length) context.emit({ kind: 'code-paths', summary: `${paths.length} ${value.applied?.status === 'applied' ? 'written' : 'affected'} path(s) · ${paths.slice(0, 4).join(', ')} · /diff` });
      if (check) context.emit({ kind: 'code-check', summary: [check.command?.join(' ').slice(0, 200), check.exitCode === null ? undefined : `exit ${check.exitCode}`,
        check.status].filter(Boolean).join(' · ') });
    };
    const withPriorTurn = (task: string) => previousTurn ? codePriorTurnInput(previousTurn, task) : task;

    function reportDiff() {
      const last = history.at(-1);
      if (!last) {
        context.emit({ kind: 'code-diff', summary: 'No completed Code turn yet' });
        return;
      }
      const paths = turnPaths(last);
      const path = last.diff ?? last.candidateDiff;
      context.emit({ kind: 'code-diff', turn: last.turn,
        summary: `Turn ${last.turn} · ${outcomes[last.outcome] ?? last.outcome} · ${paths.length} path(s)${path ? '' : ' · No patch'}` });
      for (const file of paths.slice(0, 12)) context.emit({ kind: 'code-diff', summary: `File ${file}` });
      if (paths.length > 12) context.emit({ kind: 'code-diff', summary: `… ${paths.length - 12} more path(s)` });
      const preview = last.diffPreview?.split('\n').filter(line => /^(?:@@|\+(?!\+\+)|-(?!--)|GIT binary patch)/.test(line)) ?? [];
      for (const line of preview.slice(0, 8)) context.emit({ kind: 'code-diff', summary: line });
      if (path) {
        const parts = path.match(/[\s\S]{1,250}/g)!;
        const label = last.diff ? 'Full patch' : 'Candidate patch';
        for (const [index, part] of parts.entries()) {
          context.emit({ kind: 'code-diff', path, summary: index === 0 ? `${label} · ${part}` : part });
        }
      }
    }

    async function runEditor(turn: Turn, assignment: string, index: number, signal: AbortSignal): Promise<Edit> {
      const reusable = index === 0;
      let member: Editor | undefined;
      let keep = false;
      try {
        signal.throwIfAborted();
        if (reusable && primary?.reusable && (await runtime.get(primary.id)).status === 'idle') member = primary;
        if (!member) {
          const spawned = await runtime.spawn({ profile: 'editor', requestId: randomUUID(), parentId: rootId,
            files: turn.baseline.files });
          member = { id: spawned.id, digest: turn.baseline.digest, reusable: true, retainedBytes: 0 };
          if (reusable) primary = member;
          turn.sent += turn.baseline.bytes;
        }
        turn.participants.add(member.id);
        if (member.digest !== turn.baseline.digest) {
          const installed = await runtime.files.replace(member.id, { requestId: randomUUID(), expectedDigest: member.digest,
            files: turn.baseline.files });
          if (installed.status !== 'completed' || installed.digest !== turn.baseline.digest) {
            throw new AnySwarmError('CODE_SYNC_FAILED', 'Editor did not confirm the current project bytes');
          }
          member.digest = installed.digest;
          turn.sent += turn.baseline.bytes;
        }
        signal.throwIfAborted();
        const execution = await runInput(runtime, member.id, withPriorTurn(assignment), { requestId: randomUUID(), timeoutMs: workTimeoutMs,
          signal: context.signal, beforeSend: () => { signal.throwIfAborted(); if (turn.excluded.has(member!.id)) throw new Error('Editor interrupted'); } });
        signal.throwIfAborted();
        if (turn.excluded.has(member.id)) return { agentId: member.id, status: 'interrupted', reason: 'member-intervention' };
        const snapshot = await runtime.files.snapshot(member.id, { requestId: randomUUID(), paths: ['.'] });
        signal.throwIfAborted();
        if (turn.excluded.has(member.id)) return { agentId: member.id, status: 'interrupted', reason: 'member-intervention' };
        const bytes = treeBytes(snapshot.files);
        turn.received += bytes;
        member.retainedBytes += bytes;
        member.digest = snapshot.digest;
        const files = await selectEditorFiles(context.input.cwd, turn.baseline.files, snapshot.files, turn.baseline.selection === 'git-working-tree', signal);
        const nextTransfer = Math.max(filePolicy.snapshot.maxBytes, filePolicy.replace.maxBytes);
        keep = reusable && member.retainedBytes + nextTransfer <= filePolicy.workerSpoolBytes;
        return { agentId: member.id, status: 'completed', files, output: output(execution.settled.output) };
      } catch (error) {
        return { agentId: member?.id ?? null, status: signal.aborted || (member && turn.excluded.has(member.id)) ? 'interrupted' : 'failed', reason: errorCode(error) };
      } finally {
        if (member && !keep) {
          member.reusable = false;
          if (!context.signal.aborted) await runtime.stop(member.id, { timeoutMs: closeTimeoutMs }).catch(() => undefined);
        }
      }
    }

    const ask = context.clientCapabilities.questions;
    services.register('code', inProcessService({ description: 'Code Team delegation, questions and live progress', operations: {
      delegate: { description: 'Delegate one project task or two independent edits to child editors and await their results.',
        timeoutMs: workTimeoutMs + 60_000, idempotent: true, sideEffect: 'write', inputSchema: {
          type: 'object', required: ['tasks'], additionalProperties: false,
          properties: { tasks: { type: 'array', minItems: 1, maxItems: maxEditors, items: textSchema } },
        } },
      ...(ask ? { ask: { description: 'Ask the user a specific question needed to proceed.', idempotent: true, sideEffect: 'write' as const,
        timeoutMs: 65_000, inputSchema: { type: 'object', required: ['text'], additionalProperties: false,
          properties: { text: { type: 'string', minLength: 1, maxLength: 2048 } } } } } : {}),
    } }, {
      async delegate(input, request) {
        request.assertAuthorized();
        const turn = active;
        if (!turn || rootId !== request.caller.agentId || turn.controller.signal.aborted || turn.editors) {
          throw new AnySwarmError('NOT_ALLOWED', 'Each active Root turn may delegate one batch');
        }
        const tasks = (input as { tasks: string[] }).tasks;
        const signal = AbortSignal.any([closed, turn.controller.signal, request.signal]);
        stage('editing');
        turn.editors = Promise.all(tasks.map((task, index) => runEditor(turn, task, index, signal)));
        const results = await turn.editors;
        request.assertAuthorized();
        signal.throwIfAborted();
        stage('root-review');
        return results.map(result => {
          if (result.status !== 'completed') return result;
          const proposal = prepareCodeCandidate(turn.baseline.files, turn.baseline.files, [result.files], bounds);
          return { agentId: result.agentId, status: proposal.status, paths: proposal.status === 'ready'
            ? proposal.changes.slice(0, 120).map(change => change.path) : [...proposal.paths].slice(0, 120), output: result.output };
        });
      },
      ...(ask ? { async ask(input: JsonValue, request: ServiceRequest) {
        const turn = active;
        if (!turn) throw new AnySwarmError('NOT_ALLOWED', 'No Code task is in progress');
        const agentId = request.caller.agentId;
        const id = createHash('sha256').update(JSON.stringify([agentId, request.envelope.operation_id])).digest('hex');
        const answer = await context.askUser({ kind: 'text', requestId: 'code-ask:' + id, agentId,
          text: (input as { text: string }).text }, { id, agentId,
          signal: AbortSignal.any([request.signal, turn.controller.signal]), assertAuthorized: request.assertAuthorized });
        return { answer };
      } } : {}),
    }, { readState: () => ({ state: progress(), capturedAt: new Date().toISOString(), presentation: { summary: [
      { label: 'Stage', path: '/stage' }, { label: 'Turn', path: '/turn' }, { label: 'Editor', path: '/editorId' },
      { label: 'Bytes sent', path: '/filesSentBytes' }, { label: 'Bytes received', path: '/filesReceivedBytes' },
    ] } }) }), { toolMode });

    async function interrupt(turn: Turn, requestId: string) {
      if (turn.controller.signal.aborted) return;
      turn.controller.abort();
      await Promise.allSettled([...turn.participants].map(id => runtime.interrupt(id, { requestId: requestId + '-' + id })));
    }

    async function completeTurn(turn: Turn, task: string) {
      const signal = AbortSignal.any([closed, turn.controller.signal]);
      const run = await runInput(runtime, rootId!, withPriorTurn(task), { requestId: randomUUID(), timeoutMs: workTimeoutMs + 60_000,
        signal: context.signal, beforeSend: () => signal.throwIfAborted() });
      const edits = await turn.editors;
      signal.throwIfAborted();
      const rootReply = output(run.settled.output);
      if (!edits) return { outcome: 'incomplete', reason: 'Root did not delegate the project task', rootReply };
      const usable = edits.filter((edit): edit is Extract<Edit, { status: 'completed' }> =>
        edit.status === 'completed' && !turn.excluded.has(edit.agentId));
      const members = edits.map(edit => ({ agentId: edit.agentId, status: edit.agentId && turn.excluded.has(edit.agentId) ? 'interrupted' : edit.status }));
      if (!usable.length) return { outcome: 'incomplete', reason: 'No editor finished with a usable candidate', members, rootReply };

      stage('integration');
      const live = await context.captureProject(signal);
      try {
        const candidate = prepareCodeCandidate(turn.baseline.files, live.files, usable.map(edit => edit.files), bounds, candidateBudget);
        if (candidate.status === 'conflict') return { outcome: 'conflict', paths: candidate.paths, members, rootReply };
        const diff = await writeCodeDiff(context.outputDir, turn.number, candidate.changes, bounds);
        if (diff) artifacts.push({ kind: 'code-candidate-diff', path: diff.path });
        let command = config.check === false ? undefined : config.check;
        if (config.check === undefined && ask) {
          const suggestion = suggestedCheck(live.files);
          if (suggestion) {
            const allowed = await context.askUser({ kind: 'confirm', requestId: `code-check-${turn.number}`,
              text: codeCheckQuestion(suggestion) },
            { id: `code-candidate-${turn.number}`, signal });
            if (allowed) command = suggestion;
          }
        }
        stage('verification');
        let verification = await verifyCodeCandidate(context.outputDir, candidate, command, checkTimeoutMs, signal, candidateBudget);
        signal.throwIfAborted();
        if (usable.some(edit => turn.excluded.has(edit.agentId))) {
          return { outcome: 'interrupted', reason: 'An editor in the candidate was stopped during integration or checks',
            candidateDiff: diff?.path ?? null, diffPreview: diff?.preview ?? null, paths: candidate.changes.map(change => change.path), verification, rootReply };
        }
        if (verification.status !== 'passed' && verification.status !== 'unverified') {
          return { outcome: 'check-failed', candidateDiff: diff?.path ?? null, diffPreview: diff?.preview ?? null,
            paths: candidate.changes.map(change => change.path), verification, members, rootReply };
        }
        turn.applying = true;
        stage('writeback');
        const applied = await applyCodeChanges(context.input.cwd, context.outputDir, candidate.changes, signal);
        if ('recoveryDirectory' in applied && applied.recoveryDirectory) {
          artifacts.push({ kind: 'code-writeback-recovery', path: applied.recoveryDirectory });
        }
        if (applied.status !== 'applied') return { outcome: applied.status, applied, candidateDiff: diff?.path ?? null,
          diffPreview: diff?.preview ?? null, verification, members, rootReply };
        const outcome = usable.length === edits.length ? 'applied' : 'partial';
        try {
          const final = await context.captureProject();
          try {
            let observedDiff = diff;
            if (final.digest !== candidate.digest) {
              verification = { ...verification, status: 'stale' };
              const changedPaths = new Set(applied.paths);
              const selected = (files: FileTree) => Object.fromEntries(Object.entries(files).filter(([path]) => changedPaths.has(path)));
              const current = selected(live.files);
              const observation = prepareCodeCandidate(current, current, [selected(final.files)], bounds);
              if (observation.status !== 'ready') throw new AnySwarmError('CODE_OBSERVED_DIFF_CONFLICT', 'Could not compare written paths');
              observedDiff = await writeCodeDiff(context.outputDir, turn.number, observation.changes, bounds, true);
              if (observedDiff) artifacts.push({ kind: 'code-observed-diff', path: observedDiff.path });
            }
            return { outcome, applied, digest: final.digest, verification, diff: observedDiff?.path ?? null,
              diffPreview: observedDiff?.preview ?? null, members, rootReply };
          } finally { await final.dispose(); }
        } catch (error) {
          return { outcome: 'writeback-unconfirmed', applied, reason: errorCode(error), candidateDiff: diff?.path ?? null, diffPreview: diff?.preview ?? null,
            verification: { ...verification, status: 'stale' }, members, rootReply };
        }
      } finally { await live.dispose(); }
    }

    try {
      const result = await context.runWithRuntime({ closeTimeoutMs,
        async createRuntime() {
          runtime = await createRuntime({ sandbox, executor: config.executor, connection: config.connection,
            models: config.models, filePolicy: config.filePolicy, services, outputDir: context.outputDir, maxAgents: 1 + maxEditors,
            profiles: {
              root: { image: config.image, model, writable: false, addedSystemPrompt: rolePrompt(codeRootPrompt), services: { code: ask ? ['delegate', 'ask'] : ['delegate'] } },
              editor: { image: config.image, model, writable: true, addedSystemPrompt: rolePrompt(codeEditorPrompt), services: ask ? { code: ['ask'] } : {} },
            } });
          observation = observeProjectRuntime(runtime, context, progress, {
            capabilities: { send: { supported: native.activeSteer, text: true, modes: ['steer'] },
              interrupt: { supported: native.queuedInputCancellation }, stop: { supported: true } },
            handlers: {
              send(id, payload, request) {
                if (!active?.participants.has(id) || active.excluded.has(id)) throw new AnySwarmError('NOT_ALLOWED', 'Choose a member working on the current turn');
                const { input, options } = payload as { input: string; options: SendOptions };
                return runtime.send(id, input, { ...options, requestId: request.operationId, mode: 'steer', wakeIfIdle: false });
              },
              async interrupt(id, _payload, request) {
                if (id === rootId) {
                  if (active) await interrupt(active, request.operationId + '-turn');
                  else turnController?.abort();
                } else if (active?.participants.has(id) && !active.applying) active.excluded.add(id);
                return runtime.interrupt(id, { requestId: request.operationId });
              },
              async stop(id) {
                if (id === rootId) {
                  rootStopped = true;
                  if (active) await interrupt(active, randomUUID());
                  else turnController?.abort();
                } else if (active?.participants.has(id) && !active.applying) active.excluded.add(id);
                const stopped = await runtime.stop(id, { timeoutMs: closeTimeoutMs });
                if (id === rootId) stopping.abort();
                return stopped;
              },
            },
            reconcile: (operation, id, request) => observation!.reconcile(id, operation, request.operationId),
          });
          return runtime;
        },
        async run() {
          const listening = addAbortListener(closed, () => wake.resolve());
          try {
            rootId = (await runtime.spawn({ profile: 'root', requestId: 'code-root' })).id;
            context.registerInput(async (payload, request) => {
              if (typeof payload !== 'string' || !payload.trim() || Buffer.byteLength(payload) > 65_536) {
                throw new AnySwarmError('INVALID_HARNESS_INPUT', 'Enter a coding request of at most 64 KiB');
              }
              request.signal.throwIfAborted();
              if (payload.trim() === '/diff') {
                reportDiff();
                return { disposition: 'reported' };
              }
              if (payload.trim() === '/interrupt') {
                if (!turnController) return { disposition: 'idle' };
                if (active) await interrupt(active, request.operationId);
                else turnController.abort();
                return { disposition: 'interrupt-requested' };
              }
              if (closed.aborted || rootStopped) throw new AnySwarmError('NOT_ALLOWED', 'Code is closing');
              if (queued) return { disposition: 'busy' };
              queued = payload;
              wake.resolve();
              return { disposition: 'queued' };
            });
            context.markRunning();
            while (!closed.aborted) {
              if (!queued) { stage('ready'); await wake.promise; continue; }
              const task = queued;
              queued = '';
              wake = Promise.withResolvers<void>();
              const index = ++number;
              const controller = new AbortController();
              turnController = controller;
              stage('capture');
              let fresh: Awaited<ReturnType<typeof context.captureProject>> | undefined;
              try {
                const baseline = index === 1 ? context.initial : fresh = await context.captureProject(controller.signal);
                controller.signal.throwIfAborted();
                active = { number: index, baseline, controller, participants: new Set([rootId]), excluded: new Set(), applying: false, sent: 0, received: 0 };
                stage('root-planning');
                const value = await completeTurn(active, task);
                record({ ...value, turn: index, filesSentBytes: active.sent, filesReceivedBytes: active.received });
              } catch (error) {
                record({ turn: index, outcome: controller.signal.aborted || closed.aborted ? 'interrupted' : 'failed', reason: errorCode(error) });
                if (!controller.signal.aborted && !closed.aborted && ['input_timeout', 'input_unknown', 'previous_submission_unresolved', 'agent_exited', 'agent_failed'].includes(errorCode(error))) {
                  rootStopped = true;
                  stopping.abort();
                }
              } finally {
                controller.abort();
                await active?.editors?.catch(() => undefined);
                active = undefined;
                turnController = undefined;
                await fresh?.dispose();
              }
              if (context.lifetime === 'task') break;
            }
            stage('closing');
            return { cwd: context.input.cwd, rootId, turns: history };
          } finally { listening[Symbol.dispose](); }
        },
        detail: progress,
      });
      const last = history.at(-1);
      const applied = last && typeof last === 'object' && !Array.isArray(last) && last.outcome === 'applied';
      return { ...result, ...(context.lifetime === 'task' && result.outcome === 'completed' && !applied ?
        { outcome: 'failed' as const, reason: 'CODE_TURN_INCOMPLETE' } : {}), artifacts: [...artifacts, ...result.artifacts] };
    } finally { observation?.close(); }
  },
};

export default harness;
