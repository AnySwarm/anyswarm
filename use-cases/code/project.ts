import { createHash, randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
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
type Root = { id: string; digest: CompleteFileDigest | undefined; retainedBytes: number };
type Edit = { agentId: string; status: 'completed'; files: FileTree; output: string } |
  { agentId: string | null; status: 'interrupted' | 'failed'; reason: string };
type Capture = Parameters<Harness['run']>[0]['initial'];
type Child = { task: string; result: Promise<Edit>; review?: ReturnType<typeof summarizeEditor>;
  paths?: readonly string[]; resolvedPaths: Set<string> };
type Turn = { number: number; baseline: Capture; controller: AbortController; participants: Set<string>;
  excluded: Set<string>; applying: boolean; launches: Promise<unknown>[]; children: Map<string, Child>;
  sandboxesStarted: number; sent: number; received: number };
type TurnResult = Record<string, unknown> & { outcome: string; turn: number; reason?: string;
  paths?: readonly string[]; applied?: { status: string; paths: readonly string[] };
  verification?: { status: string; command: readonly string[] | null; exitCode: number | null; output: string };
  diff?: string | null; candidateDiff?: string | null; diffPreview?: string | null };

const stages: Readonly<Record<string, string>> = {
  capture: 'Reading the current project', ready: 'Ready for a task', editing: 'Root is working',
  integration: 'Combining project changes',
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
// Leave room for JSON escaping, the patch, and output within the Bridge response limit.
const childPathsPerPage = 64;
const output = (text: string | undefined) => (text ?? '').slice(-8192);
const treeBytes = (files: FileTree) => Object.values(files).reduce((total, file) => total + Buffer.byteLength(file.data, file.encoding), 0);

function inputBudget(policy: ReturnType<typeof resolveFilePolicy>): FileBudget {
  const stages = [policy.initial, policy.snapshot, policy.replace];
  const max = (key: keyof FileBudget) => Math.max(...stages.map(stage => stage[key]));
  return { maxBytes: max('maxBytes'), maxFileBytes: max('maxFileBytes'), maxFiles: max('maxFiles'),
    maxEntries: max('maxEntries'), timeoutMs: max('timeoutMs') };
}

async function summarizeEditor(turn: Turn, edit: Edit, outputDir: string, bounds: FileBudget) {
  if (edit.status !== 'completed') return edit;
  const proposal = prepareCodeCandidate(turn.baseline.files, turn.baseline.files, [edit.files], bounds);
  if (proposal.status !== 'ready') return { agentId: edit.agentId, status: 'conflict' as const, paths: proposal.paths };
  const directory = await mkdtemp(join(outputDir, '.editor-patch-'));
  try {
    const diff = await writeCodeDiff(directory, turn.number, proposal.changes, bounds);
    const complete = !diff || (await stat(diff.path)).size <= Buffer.byteLength(diff.preview);
    return { agentId: edit.agentId, status: 'completed' as const, paths: proposal.changes.map(change => change.path),
      output: edit.output, patch: diff?.preview ?? '', complete };
  } finally { await rm(directory, { recursive: true, force: true }); }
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
    let root: Root | undefined;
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
    const exitStatus = () => phase === 'ready' && !queued ? (history.at(-1)?.outcome === 'applied' ? 0 : 1) : undefined;
    const progress = () => json({ stage: phase, cwd: context.input.cwd, rootId: rootId ?? null,
      editorIds: [...(active?.children.keys() ?? [])], turn: number,
      exitCode: exitStatus(),
      filesSentBytes: active?.sent ?? 0, filesReceivedBytes: active?.received ?? 0,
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
      if (check && check.status !== 'passed' && check.status !== 'unverified') {
        for (const line of check.output.split(/\r?\n/).filter(line => line.trim()).slice(-4)) {
          context.emit({ kind: 'code-check-output', summary: line.slice(0, 240) });
        }
      }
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

    async function spawnMember(turn: Turn, profile: 'root' | 'editor') {
      const member = await runtime.spawn({ profile, requestId: randomUUID(), files: turn.baseline.files,
        ...(profile === 'editor' ? { parentId: rootId } : {}) });
      turn.participants.add(member.id);
      turn.sandboxesStarted++;
      turn.sent += turn.baseline.bytes;
      return member.id;
    }

    async function prepareRoot(turn: Turn) {
      const transferReserve = Math.max(filePolicy.snapshot.maxBytes, filePolicy.replace.maxBytes);
      if (root && (!root.digest || root.retainedBytes + transferReserve > filePolicy.workerSpoolBytes)) {
        const receipt = await runtime.stop(root.id, { timeoutMs: closeTimeoutMs });
        if (receipt.execution !== 'stopped' || receipt.cleanup !== 'complete') {
          throw new AnySwarmError('CODE_ROOT_CLEANUP_PENDING', 'Could not retire the previous Root');
        }
        root = undefined;
        rootId = undefined;
      }
      turn.controller.signal.throwIfAborted();
      if (!root) {
        rootId = await spawnMember(turn, 'root');
        root = { id: rootId, digest: turn.baseline.digest, retainedBytes: 0 };
      } else {
        turn.participants.add(root.id);
        if (root.digest && root.digest !== turn.baseline.digest) {
          const expectedDigest = root.digest;
          root.digest = undefined;
          const installed = await runtime.files.replace(root.id, { requestId: randomUUID(), expectedDigest,
            files: turn.baseline.files });
          if (installed.status !== 'completed' || installed.digest !== turn.baseline.digest) {
            root.digest = undefined;
            throw new AnySwarmError('CODE_SYNC_FAILED', 'Root did not confirm the current project bytes');
          }
          root.digest = installed.digest;
          turn.sent += turn.baseline.bytes;
        }
      }
      return root;
    }

    async function snapshotMember(turn: Turn, agentId: string) {
      const snapshot = await runtime.files.snapshot(agentId, { requestId: randomUUID(), paths: ['.'] });
      const bytes = treeBytes(snapshot.files);
      turn.received += bytes;
      if (root?.id === agentId) {
        root.digest = snapshot.digest;
        root.retainedBytes += bytes;
      }
      return snapshot.files;
    }

    async function runEditor(turn: Turn, agentId: string, assignment: string, signal: AbortSignal): Promise<Edit> {
      let result: Edit;
      try {
        signal.throwIfAborted();
        const execution = await runInput(runtime, agentId, withPriorTurn(assignment), {
          requestId: randomUUID(), timeoutMs: workTimeoutMs, signal: context.signal,
          beforeSend: () => { signal.throwIfAborted(); if (turn.excluded.has(agentId)) throw new Error('Editor interrupted'); },
        });
        signal.throwIfAborted();
        if (turn.excluded.has(agentId)) throw new Error('Editor interrupted');
        const snapshot = await snapshotMember(turn, agentId);
        signal.throwIfAborted();
        const files = await selectEditorFiles(context.input.cwd, turn.baseline.files, snapshot, turn.baseline.selection === 'git-working-tree', signal);
        result = { agentId, status: 'completed', files, output: output(execution.settled.output) };
      } catch (error) {
        result = { agentId, status: signal.aborted || turn.excluded.has(agentId) ? 'interrupted' : 'failed', reason: errorCode(error) };
      }
      if (!context.signal.aborted) {
        const stopped = await runtime.stop(agentId, { timeoutMs: closeTimeoutMs }).catch(() => undefined);
        if (stopped?.execution !== 'stopped' || stopped.cleanup !== 'complete') {
          result = { agentId, status: 'failed', reason: 'CODE_EDITOR_CLEANUP_PENDING' };
        }
      }
      if (turn.excluded.has(agentId)) result = { agentId, status: 'interrupted', reason: 'member-intervention' };
      context.emit({ kind: 'code-child', agentId, summary: 'Editor ' + result.status });
      return result;
    }

    function rootTurn(request: ServiceRequest) {
      request.assertAuthorized();
      if (!active || request.caller.agentId !== rootId || active.controller.signal.aborted) {
        throw new AnySwarmError('NOT_ALLOWED', 'Only the active Root may delegate Code work');
      }
      return active;
    }

    const ask = context.clientCapabilities.questions;
    services.register('code', inProcessService({ description: 'Code Team delegation, questions and live progress', operations: {
      spawn_agent: { description: 'Start a child editor in an isolated copy and return its Agent ID while it works.',
        timeoutMs: workTimeoutMs, idempotent: true, sideEffect: 'write', inputSchema: {
          type: 'object', required: ['task'], additionalProperties: false, properties: { task: textSchema },
        } },
      send_message: { description: 'Send steering to a child editor working on this turn.', idempotent: true, sideEffect: 'write', inputSchema: {
        type: 'object', required: ['agentId', 'message'], additionalProperties: false,
        properties: { agentId: { type: 'string', maxLength: 80 }, message: textSchema },
      } },
      wait_agent: { description: 'Collect a child editor result, changed paths, and a bounded patch. Pass nextOffset to see more paths.',
        timeoutMs: workTimeoutMs + closeTimeoutMs + 15_000, idempotent: true, sideEffect: 'write', inputSchema: {
          type: 'object', required: ['agentId'], additionalProperties: false, properties: {
            agentId: { type: 'string', maxLength: 80 }, offset: { type: 'integer', minimum: 0 },
          },
        } },
      resolve_agent: { description: 'Use your own workspace version for the given collected child paths that you revised or rejected.',
        idempotent: true, sideEffect: 'write', inputSchema: {
          type: 'object', required: ['agentId', 'paths'], additionalProperties: false,
          properties: { agentId: { type: 'string', maxLength: 80 },
            paths: { type: 'array', minItems: 1, maxItems: childPathsPerPage, items: { type: 'string', maxLength: 4096 } } },
        } },
      ...(ask ? { ask: { description: 'Ask the user a specific question needed to proceed.', idempotent: true, sideEffect: 'write' as const,
        timeoutMs: 65_000, inputSchema: { type: 'object', required: ['text'], additionalProperties: false,
          properties: { text: { type: 'string', minLength: 1, maxLength: 2048 } } } } } : {}),
    } }, {
      async spawn_agent(input, request) {
        const turn = rootTurn(request);
        if (turn.launches.length >= maxEditors) throw new AnySwarmError('CAPACITY_EXCEEDED', 'This Code turn reached its editor limit');
        const { task } = input as { task: string };
        const signal = AbortSignal.any([closed, turn.controller.signal]);
        const started = (async () => {
          const agentId = await spawnMember(turn, 'editor');
          const result = runEditor(turn, agentId, task, signal);
          turn.children.set(agentId, { task, result, resolvedPaths: new Set() });
          context.emit({ kind: 'code-child', agentId, summary: 'Editor assigned · ' + task.slice(0, 200) });
          request.assertAuthorized();
          signal.throwIfAborted();
          return { agentId, status: 'started' };
        })();
        turn.launches.push(started);
        return started;
      },
      async send_message(input, request) {
        const turn = rootTurn(request);
        const { agentId, message } = input as { agentId: string; message: string };
        if (!turn.children.has(agentId) || turn.excluded.has(agentId)) {
          throw new AnySwarmError('NOT_ALLOWED', 'Choose an active Editor from this turn');
        }
        const receipt = await runtime.send(agentId, message, { requestId: request.envelope.operation_id, mode: 'steer', wakeIfIdle: false });
        return json(receipt);
      },
      async wait_agent(input, request) {
        const turn = rootTurn(request);
        const { agentId, offset = 0 } = input as { agentId: string; offset?: number };
        const child = turn.children.get(agentId);
        if (!child) throw new AnySwarmError('NOT_ALLOWED', 'Choose an Editor from this turn');
        const edit = await child.result;
        request.assertAuthorized();
        child.review ??= summarizeEditor(turn, edit, context.outputDir, bounds);
        const result = await child.review;
        request.assertAuthorized();
        if (!('paths' in result)) return json(result);
        if (result.status === 'completed') child.paths = result.paths;
        const next = offset + childPathsPerPage;
        return json({ ...result, paths: result.paths.slice(offset, next), totalPaths: result.paths.length,
          nextOffset: next < result.paths.length ? next : null });
      },
      resolve_agent(input, request) {
        const turn = rootTurn(request);
        const { agentId, paths } = input as { agentId: string; paths: string[] };
        const child = turn.children.get(agentId);
        if (!child?.paths || !paths.every(path => child.paths!.includes(path))) {
          throw new AnySwarmError('NOT_ALLOWED', 'Resolve only paths from a collected child result');
        }
        for (const path of paths) child.resolvedPaths.add(path);
        return { agentId, totalResolved: child.resolvedPaths.size };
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
      { label: 'Stage', path: '/stage' }, { label: 'Turn', path: '/turn' }, { label: 'Editors', path: '/editorIds' },
      { label: 'Bytes sent', path: '/filesSentBytes' }, { label: 'Bytes received', path: '/filesReceivedBytes' },
    ] } }) }), { toolMode });

    async function interrupt(turn: Turn, requestId: string, skip?: string) {
      if (turn.controller.signal.aborted) return;
      turn.controller.abort();
      await Promise.allSettled([...turn.participants].filter(id => id !== skip)
        .map(id => runtime.interrupt(id, { requestId: requestId + '-' + id })));
    }

    async function settleEditors(turn: Turn) {
      const launched = await Promise.allSettled(turn.launches);
      const edits = await Promise.all([...turn.children.values()].map(child => child.result));
      return { edits, launchFailed: launched.some(receipt => receipt.status === 'rejected') };
    }

    function editorProposal(turn: Turn, edit: Extract<Edit, { status: 'completed' }>) {
      const resolvedPaths = turn.children.get(edit.agentId)?.resolvedPaths;
      if (!resolvedPaths?.size) return edit.files;
      const proposal = new Map(Object.entries(edit.files));
      for (const path of resolvedPaths) {
        if (Object.hasOwn(turn.baseline.files, path)) proposal.set(path, turn.baseline.files[path]);
        else proposal.delete(path);
      }
      return Object.fromEntries(proposal);
    }

    async function completeTurn(turn: Turn, task: string) {
      const signal = AbortSignal.any([closed, turn.controller.signal]);
      const member = await prepareRoot(turn);
      signal.throwIfAborted();
      stage('editing');
      member.digest = undefined;
      const run = await runInput(runtime, member.id, withPriorTurn(task), { requestId: randomUUID(), timeoutMs: workTimeoutMs + 60_000,
        signal: context.signal, beforeSend: () => signal.throwIfAborted() });
      const { edits, launchFailed } = await settleEditors(turn);
      signal.throwIfAborted();
      const rootReply = output(run.settled.output);
      const rootFiles = await selectEditorFiles(context.input.cwd, turn.baseline.files, await snapshotMember(turn, member.id),
        turn.baseline.selection === 'git-working-tree', signal);
      const members = [{ agentId: member.id, role: 'root', status: 'completed' }, ...edits.map(edit => {
        const child = edit.agentId ? turn.children.get(edit.agentId) : undefined;
        const status = edit.agentId && turn.excluded.has(edit.agentId) ? 'interrupted' :
          edit.status === 'completed' && child?.paths === undefined ? 'uncollected' : edit.status;
          return { agentId: edit.agentId, role: 'editor', task: child?.task, paths: child?.paths?.slice(0, 120), pathCount: child?.paths?.length,
          resolvedPaths: child && Array.from(child.resolvedPaths).slice(0, childPathsPerPage),
          resolvedPathCount: child?.resolvedPaths.size, status, reason: 'reason' in edit ? edit.reason : undefined };
      })];
      const usable = edits.filter((edit): edit is Extract<Edit, { status: 'completed' }> =>
        edit.status === 'completed' && !turn.excluded.has(edit.agentId) && turn.children.get(edit.agentId)?.paths !== undefined);
      const partial = launchFailed || usable.length !== edits.length;

      stage('integration');
      const live = await context.captureProject(signal);
      try {
        const candidate = prepareCodeCandidate(turn.baseline.files, live.files,
          [rootFiles, ...usable.map(edit => editorProposal(turn, edit))], bounds, candidateBudget);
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
        let verification = await verifyCodeCandidate(context.outputDir, candidate, command, checkTimeoutMs, signal, candidateBudget, context.input.cwd);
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
        const outcome = partial ? 'partial' : 'applied';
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
              ...(partial ? { reason: 'Some delegated work did not finish or was not collected' } : {}),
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
              root: { image: config.image, model, writable: true, addedSystemPrompt: rolePrompt(codeRootPrompt),
                services: { code: ['spawn_agent', 'wait_agent', 'resolve_agent',
                  ...(native.activeSteer ? ['send_message'] : []), ...(ask ? ['ask'] : [])] } },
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
                  if (active) await interrupt(active, request.operationId + '-turn', id);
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
              context.updateStatus({ business: progress() });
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
                active = { number: index, baseline, controller, participants: new Set(), excluded: new Set(), applying: false,
                  launches: [], children: new Map(), sandboxesStarted: 0, sent: 0, received: 0 };
                const value = await completeTurn(active, task);
                record({ ...value, turn: index, sandboxesStarted: active.sandboxesStarted,
                  filesSentBytes: active.sent, filesReceivedBytes: active.received });
              } catch (error) {
                if (active && root && !root.digest && controller.signal.aborted && !closed.aborted) {
                  try {
                    if ((await runtime.get(root.id)).status === 'idle') await snapshotMember(active, root.id);
                  } catch { /* An unconfirmed workspace is retired before the next turn. */ }
                }
                record({ turn: index, outcome: controller.signal.aborted || closed.aborted ? 'interrupted' : 'failed', reason: errorCode(error),
                  sandboxesStarted: active?.sandboxesStarted ?? 0,
                  filesSentBytes: active?.sent ?? 0, filesReceivedBytes: active?.received ?? 0 });
                if (!controller.signal.aborted && !closed.aborted && ['input_timeout', 'input_unknown', 'previous_submission_unresolved', 'agent_exited', 'agent_failed'].includes(errorCode(error))) {
                  rootStopped = true;
                  stopping.abort();
                }
              } finally {
                controller.abort();
                if (active) await settleEditors(active);
                active = undefined;
                turnController = undefined;
                await fresh?.dispose();
              }
              if (context.lifetime === 'task') break;
            }
            const exitCode = exitStatus() ?? 1;
            stage('closing');
            return { cwd: context.input.cwd, rootId, turns: history, exitCode };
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
