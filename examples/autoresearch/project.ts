import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createRuntime, createSandbox, getExecutorCapabilities, observeProjectRuntime, ProjectPreflightError, runInput, ServiceRegistry,
  type CloseReceipt, type Harness, type Profile, type HarnessContext, type HarnessJson, type InterruptReceipt, type JsonValue, type Runtime } from '@anyswarm/core';
import { checkBudget, modelConfigurationError, type ResearchConfiguration } from './config.js';
import { appendResearchEvent, candidatePath, createResearch, readFinalEvaluation, researchOperations, withDeadline } from './research-service.js';

const instructions = `You are one of several equal research peers exploring the same goal. Choose your own concrete direction and coordinate directly with peers.
Use the following CLI directly in your private project. The host already provides this Service.
  swarm service invoke research board
  swarm service invoke research claim --direction 'specific hypothesis'
  swarm service invoke research publish --kind finding --summary 'observed result and evidence'
  swarm service invoke research message --peer '<agentId from board>' --summary 'question or evidence'
For patches, use a Git baseline before edits. If none exists, run: git init -q && git add . && git -c user.name=Peer -c user.email=peer@local commit -qm starter
Get a small complete candidate ready early so peers can review it while train runs. Run local checks and submit changes against the ORIGINAL starter:
  git diff HEAD > ${candidatePath}
  swarm service invoke research submit --summary 'change and local checks'
Read the board again after submitting or in the middle of a long task. When another candidate is available, fetch all its read_patch segments and review or improve it:
  swarm service invoke research read_patch --candidate candidate-1 --offset 0
Decode the result data from base64 and concatenate it in order until nextOffset is null. Inspect or test that candidate and record a concrete observation with:
  swarm service invoke research publish --kind review --candidate candidate-1 --summary 'what you checked and learned'
A revised submission can reference that candidate using --stdin with JSON fields summary and basedOn. Use only public train feedback. Publish specific findings including failed approaches. Finish each turn once you have useful progress to report.`;

type ReviewCandidate = { candidate: string; sha256: string };

function reviewNotice({ candidate, sha256 }: ReviewCandidate) {
  return `A peer submitted ${candidate} (SHA-256 ${sha256}). Take a short review pass now, then resume your own direction.
Read and inspect the actual patch:
  swarm service invoke research read_patch --candidate ${candidate} --offset 0 | python3 -c 'import base64,json,sys; p=json.load(sys.stdin)["result"]; print(base64.b64decode(p["data"]).decode("utf-8", "replace")); print("nextOffset:",p["nextOffset"])'
If nextOffset is a number, repeat with that offset until it is null. Then record an observation about the implementation, with a concrete risk, check or improvement:
  swarm service invoke research publish --kind review --candidate ${candidate} --summary 'your observation'
To submit an improvement based on this patch, set basedOn to ${candidate} in the submit JSON.`;
}

function configuration(value: unknown): ResearchConfiguration {
  const config = value as ResearchConfiguration | undefined;
  if (!config || !config.goal?.trim() || !['max', 'min'].includes(config.direction) ||
      !config.evaluator || typeof config.evaluator.train !== 'function' || typeof config.evaluator.final !== 'function' ||
      !config.executor || !config.image || !config.model || !config.sandbox || !config.connection ||
      (config.targetScore !== undefined && !Number.isFinite(config.targetScore))) {
    throw new ProjectPreflightError('AUTORESEARCH_CONFIG_REQUIRED', 'Run anyswarm --harness autoresearch --config ./research.ts --prompt <goal> with a trusted evaluator and runtime settings.');
  }
  for (const ms of [config.evaluationTimeoutMs, config.closeTimeoutMs]) {
    if (ms !== undefined && (!Number.isSafeInteger(ms) || ms < 1 || ms > 2_147_483_647)) {
      throw new ProjectPreflightError('AUTORESEARCH_CONFIG_INVALID', 'Evaluator timeouts must be positive millisecond values.');
    }
  }
  const problem = modelConfigurationError(config.model, config.executor);
  if (problem) throw new ProjectPreflightError('AUTORESEARCH_MODEL_REQUIRED', problem);
  if (config.maxPatchBytes !== undefined && (!Number.isSafeInteger(config.maxPatchBytes) || config.maxPatchBytes <= 0)) {
    throw new ProjectPreflightError('AUTORESEARCH_CONFIG_INVALID', 'The candidate patch limit must be a positive byte count.');
  }
  return { ...config, budget: checkBudget(config.budget) };
}

export function resolveWorkspace({ cwd, configuration }: { cwd: string; configuration?: unknown }) {
  const target = (configuration as ResearchConfiguration | undefined)?.targetPath;
  return typeof target === 'string' && target.trim() ? resolve(cwd, target) : cwd;
}

type PeerWork = {
  controller: AbortController;
  interrupt?: Promise<InterruptReceipt>;
  review?: ReviewCandidate;
  reviewOfferedInTurn?: boolean;
};

const streamedEvents = new Set([
  'peer.ready', 'peer.claim', 'peer.steer', 'peer.interrupt', 'peer.stop', 'peer.turn-ended', 'team.ready',
  'peer.review-notice', 'peer.read-patch', 'peer.review', 'peer.turn-retry', 'candidate.queued', 'candidate.built-on', 'candidate.best', 'train.returned', 'train.unknown',
  'train.waiting', 'train.quota-exhausted', 'final.waiting', 'final.selected', 'final.returned',
]);

async function modelUsage(directory: string, peers: { agentId: string; label: string }[]) {
  const trace = join(directory, 'model-trace');
  const attempts = await readdir(trace).catch(() => []);
  let inputTokens = 0;
  let outputTokens = 0;
  let attemptsWithUsage = 0;
  const intervals: { agentId: string; start: number; end: number }[] = [];
  const upstreamModels = new Map<string, number>();
  const requestIntervals: { from: number; to: number; peers: number }[] = [];
  const summarized = new Map(peers.map(peer => [peer.agentId, { ...peer, dispatched: 0, succeeded: 0 }]));
  for (const id of attempts) {
    const attempt = (file: string) => readFile(join(trace, id, file), 'utf8').then(text => JSON.parse(text)).catch(() => null);
    const [request, result] = await Promise.all([attempt('request.json'), attempt('result.json')]);
    const peer = summarized.get(request?.agentId);
    if (!peer) continue;
    peer.dispatched++;
    if (Number.isSafeInteger(result?.usage?.inputTokens) && Number.isSafeInteger(result?.usage?.outputTokens)) {
      attemptsWithUsage++;
      inputTokens += result.usage.inputTokens;
      outputTokens += result.usage.outputTokens;
    }
    if (result?.state !== 'completed' || result?.upstreamStatus !== 200) continue;
    peer.succeeded++;
    const models = new Set<string>();
    const stream = createReadStream(join(trace, id, 'response.txt'));
    try {
      for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
        if (!line.startsWith('data:')) continue;
        try {
          const event = JSON.parse(line.slice(5));
          const model = event.type === 'response.completed' ? event.response?.model : event.model;
          if (typeof model === 'string') models.add(model.slice(0, 160));
        } catch { /* Incomplete or non-JSON SSE fields carry no model identity. */ }
      }
    } catch { /* The gateway can record the attempt even if the upstream bytes are unavailable. */ }
    finally { stream.destroy(); }
    if (models.size === 1) {
      const model = [...models][0];
      upstreamModels.set(model, (upstreamModels.get(model) ?? 0) + 1);
    }
    const start = Date.parse(request.startedAt);
    const end = Date.parse(result.endedAt);
    if (start < end) intervals.push({ agentId: peer.agentId, start, end });
  }
  const current = new Map<string, number>();
  let peakConcurrentPeers = 0;
  let lastAt: number | undefined;
  for (const point of intervals.flatMap(({ agentId, start, end }) =>
    [{ agentId, at: start, delta: 1 }, { agentId, at: end, delta: -1 }]).sort((a, b) => a.at - b.at || a.delta - b.delta)) {
    if (lastAt !== undefined && lastAt < point.at && current.size > 1) {
      requestIntervals.push({ from: lastAt, to: point.at, peers: current.size });
    }
    lastAt = point.at;
    const next = (current.get(point.agentId) ?? 0) + point.delta;
    if (next) current.set(point.agentId, next);
    else current.delete(point.agentId);
    peakConcurrentPeers = Math.max(peakConcurrentPeers, current.size);
  }
  return {
    dispatched: attempts.length, attemptsWithUsage, attemptsWithoutUsage: attempts.length - attemptsWithUsage,
    inputTokens: attemptsWithUsage ? inputTokens : null, outputTokens: attemptsWithUsage ? outputTokens : null,
    peers: [...summarized.values()], peakConcurrentPeers,
    upstreamModels: Object.fromEntries(upstreamModels),
    requestsWithoutUpstreamModel: [...summarized.values()].reduce((sum, peer) => sum + peer.succeeded, 0) -
      [...upstreamModels.values()].reduce((sum, count) => sum + count, 0),
    peerOverlapMs: requestIntervals.reduce<Record<string, number>>((summary, { from, to, peers }) => {
      summary[peers] = (summary[peers] ?? 0) + to - from;
      return summary;
    }, {}),
  };
}

const encode = (value: unknown) => JSON.parse(JSON.stringify(value)) as HarnessJson;

export default {
  apiVersion: 1,
  id: 'autoresearch',
  async run(context: HarnessContext) {
    const config = configuration(context.configuration);
    const { budget } = config;
    await config.validateStarter?.(context.initial);
    if (config.requiredFiles?.some(path => !Object.hasOwn(context.initial.files, path))) {
      throw new ProjectPreflightError('AUTORESEARCH_STARTER_INCOMPLETE', 'Project capture missed required starter files. Verify the prepared Git checkout and retry.');
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, context.signal]);
    const cleanupJudge = () => config.evaluator.close
      ? withDeadline(AbortSignal.timeout(35_000), () => config.evaluator.close!()).catch(() => 'pending' as const)
      : Promise.resolve('complete' as const);
    const registry = new ServiceRegistry();
    let deadlineAt = 0;
    let workStartedAt: number | null = null;
    let workScheduledAt: number | null = null;
    let peersReadyAt: number | null = null;
    let workEndedAt: number | null = null;
    const startingAt = Date.now();
    let releaseJudge: (() => void) | undefined;
    async function acquireJudge(kind: 'train' | 'final', operationSignal: AbortSignal) {
      const release = await config.round!.acquireJudge(kind, operationSignal);
      releaseJudge = release;
      return dropJudge;
    }
    function dropJudge() {
      releaseJudge?.();
      releaseJudge = undefined;
    }
    let runtimeAttempted = false;
    let initFailure: { runtimeId?: string; reportPath?: string; cleanup?: CloseReceipt['cleanup']; details?: JsonValue } | undefined;
    let runtime: Runtime;
    const peerLabels = Array.from({ length: budget.workers }, (_, index) => `peer-${index + 1}`);
    const executorKind = typeof config.executor === 'string' ? config.executor : config.executor.kind;
    const profile: Profile = { model: 'research', image: config.image, writable: true, services: { research: researchOperations }, addedSystemPrompt: instructions,
      ...(executorKind === 'pi' && config.piThinkingLevel !== undefined ? { session: { thinkingLevel: config.piThinkingLevel } } : {}),
      ...(config.restrictNetwork ? { network: { allow: [] } } : {}) };
    let journalError = false;
    let status = 'starting';
    const members = new Map<string, PeerWork>();
    let observation: ReturnType<typeof observeProjectRuntime> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const native = getExecutorCapabilities(config.executor);
    function offerReview(author: string, candidate: ReviewCandidate) {
      if (signal.aborted) return;
      for (const [agentId, peer] of members) {
        if (agentId === author || peer.review || peer.reviewOfferedInTurn || peer.controller.signal.aborted) continue;
        peer.review = candidate;
        if (config.reviewDelivery === 'turn-boundary' || !native.activeSteer || peer.interrupt) continue;
        void runtime.send(agentId, reviewNotice(candidate), {
          mode: 'steer', wakeIfIdle: false, requestId: `review-${candidate.candidate}`,
        }).then(receipt => {
          if (receipt.status === 'accepted' && !signal.aborted && !peer.controller.signal.aborted) {
            research.event('peer.review-notice', { agentId, ...candidate });
          }
        }).catch(() => { /* The next regular turn can carry the notice. */ });
      }
    }
    const research = createResearch({
      get outputDir() { return join(context.outputDir, runtime.id); }, direction: config.direction, maxEvaluations: budget.maxEvaluations, targetScore: config.targetScore,
      maxPatchBytes: config.maxPatchBytes,
      get deadlineAt() { return deadlineAt; }, signal, trainSignal: context.signal, evaluator: config.evaluator, evaluationTimeoutMs: config.evaluationTimeoutMs ?? 190_000,
      ...(config.round ? { acquireJudge: (waitSignal: AbortSignal) => acquireJudge('train', waitSignal) } : {}),
      stopWork: reason => controller.abort(reason),
      statusChanged: () => {
        const { best, budget: shared } = research.state();
        const summary = status + ' · train ' + shared.evaluations + '/' + shared.maxEvaluations +
          (best ? ' · best ' + best.score : '');
        context.updateStatus({ business: { summary } });
      },
      traceEvent: event => {
        if (!runtime) return;
        try { appendResearchEvent(runtime, context.outputDir, event); } catch { journalError = true; }
        if (event.agentId && event.candidate && event.sha256) {
          if (event.operation === 'candidate.queued' || event.operation === 'candidate.built-on') {
            offerReview(event.agentId, { candidate: event.candidate, sha256: event.sha256 });
          }
          const peer = members.get(event.agentId);
          const reviewed = event.operation === 'peer.review' ? event.candidate : event.basedOn;
          if (peer?.review && peer.review.candidate === reviewed) {
            peer.review = undefined;
            peer.reviewOfferedInTurn = true;
          }
        }
        if (streamedEvents.has(event.operation)) {
          const summary = [event.candidate, event.sha256?.slice(0, 12), event.score == null ? undefined : 'score ' + event.score, event.detail]
            .filter(Boolean).join(' · ');
          context.emit({ kind: event.operation, ...(event.agentId ? { agentId: research.peerLabel(event.agentId) ?? event.agentId } : {}),
            ...(summary ? { summary: summary.slice(0, 280) } : {}) });
        }
      },
      async readPatch(agentId, requestId) {
        const result = await runtime.files.snapshot(agentId, { requestId, paths: [candidatePath], maxBytes: config.maxPatchBytes ?? 1024 * 1024 });
        const file = result.files[candidatePath];
        if (!file) throw new Error(`Save a patch to ${candidatePath} before submitting`);
        return Buffer.from(file.data, file.encoding);
      },
    });
    registry.register('research', research.service, { toolMode: 'cli' });
    let close: CloseReceipt | undefined;
    let final: JsonValue | null = null;
    let judgeCleanup: 'complete' | 'pending' = 'complete';
    let error: string | null = null;
    let finalStartedAt: number | null = null;
    let finalEndedAt: number | null = null;
    let cleanupStartedAt: number | null = null;
    let searchEnd = 'workers-settled';
    let selected: ReturnType<typeof research.selection>;
    try {
      if (config.evaluator.start) {
        const startSignal = AbortSignal.any([context.signal, AbortSignal.timeout(360_000)]);
        await withDeadline(startSignal, () => config.evaluator.start!(context.outputDir, startSignal));
      }
      runtimeAttempted = true;
      runtime = await createRuntime({
        sandbox: createSandbox(config.sandboxProvider
          ? { provider: config.sandboxProvider, timeoutSeconds: config.sandbox.timeoutSeconds }
          : config.sandbox), connection: { ...config.connection, modelGateway: {
          ...config.connection.modelGateway,
          requestTimeoutMs: config.connection.modelGateway?.requestTimeoutMs ?? Math.min(budget.workMs, 180_000),
          maxRequests: budget.maxModelRequests,
        } },
        executor: config.executor, models: { research: config.model }, services: registry, maxAgents: budget.workers,
        outputDir: context.outputDir, filePolicy: config.filePolicy, profiles: Object.fromEntries(peerLabels.map(label => [label, profile])),
      });
      function member(agentId: string) {
        signal.throwIfAborted();
        const peer = members.get(agentId);
        if (!peer || peer.controller.signal.aborted) {
          throw Object.assign(new Error('Research peer is stopped.'), { code: 'PEER_STOPPED' });
        }
        return peer;
      }
      observation = observeProjectRuntime(runtime, context, undefined, {
        capabilities(agentId) {
          const peer = members.get(agentId);
          const available = !!peer && !peer.controller.signal.aborted;
          return {
            send: { supported: native.activeSteer, available: available && !peer?.interrupt, text: true, modes: ['steer'] },
            interrupt: { supported: native.queuedInputCancellation, available: available && !peer?.interrupt },
            stop: { supported: true, available },
          };
        },
        handlers: {
          async send(agentId, payload, request) {
            const peer = member(agentId);
            request.signal.throwIfAborted();
            if (peer.interrupt) throw new Error('Research peer has a pending interrupt.');
            const receipt = await runtime.send(agentId, (payload as { input: string }).input, {
              mode: 'steer', wakeIfIdle: false, requestId: request.operationId,
            });
            if (receipt.status === 'accepted') research.event('peer.steer', { agentId });
            return receipt;
          },
          async interrupt(agentId, _payload, request) {
            const peer = member(agentId);
            request.signal.throwIfAborted();
            if (peer.interrupt) throw new Error('Research peer has a pending interrupt.');
            const pending = runtime.interrupt(agentId, { requestId: request.operationId });
            peer.interrupt = pending;
            research.event('peer.interrupt', { agentId });
            return await pending;
          },
          async stop(agentId, _payload, request) {
            const peer = member(agentId);
            request.signal.throwIfAborted();
            peer.controller.abort('peer-stopped');
            research.event('peer.stop', { agentId });
            const core = await runtime.stop(agentId, { timeoutMs: 55_000 });
            return { core, harnessEffects: { status: core.cleanup === 'complete' ? 'complete' : 'pending', scheduled: false } };
          },
        },
        async reconcile(operation, agentId, request) {
          if (operation !== 'stop') return observation!.reconcile(agentId, operation, request.operationId);
          const core = (await runtime.get(agentId)).lastStop;
          return core ? { core, harnessEffects: { status: core.cleanup === 'complete' ? 'complete' : 'pending', scheduled: false } }
            : { status: 'unknown', requestId: request.requestId };
        },
      });
      status = 'spawning peers';
      research.event('run.start');
      const setup = await Promise.allSettled(peerLabels.map(async label => {
        signal.throwIfAborted();
        const peer = await runtime.spawn({ requestId: `spawn-${label}`, profile: label, files: context.initial.files });
        const member: PeerWork = { controller: new AbortController() };
        members.set(peer.id, member);
        research.addPeer(peer.id, label);
        return { peer, label, member };
      }));
      const peers = setup.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
      if (peers.length !== budget.workers) {
        const failed = setup.find(result => result.status === 'rejected');
        throw new Error(`Only ${peers.length} of ${budget.workers} research peers started${failed?.status === 'rejected' ? `: ${String(failed.reason).slice(0, 240)}` : ''}`);
      }
      signal.throwIfAborted();
      peersReadyAt = Date.now();
      if (config.round) {
        status = 'waiting for paired start';
        research.event('team.waiting');
        workScheduledAt = await config.round.ready(AbortSignal.any([signal, AbortSignal.timeout(360_000)]));
        if (!Number.isSafeInteger(workScheduledAt) || workScheduledAt < peersReadyAt) throw new Error('Invalid paired research start time');
        if (workScheduledAt > Date.now()) await delay(workScheduledAt - Date.now(), undefined, { signal });
      }
      status = 'researching';
      workStartedAt = Date.now();
      deadlineAt = (workScheduledAt ?? workStartedAt) + budget.workMs;
      deadline = setTimeout(() => controller.abort('work-deadline'), Math.max(0, deadlineAt - workStartedAt));
      context.markRunning();
      research.event('team.ready');
      await Promise.all(peers.map(async ({ peer, label, member }) => {
        const peerSignal = AbortSignal.any([signal, member.controller.signal]);
        let turn = 0;
        let settledFailures = 0;
        try {
          while (!peerSignal.aborted && !research.stopReason()) {
            if (member.interrupt) {
              const receipt = await withDeadline(peerSignal, () => member.interrupt!);
              if (receipt.status !== 'interrupted') break;
              member.interrupt = undefined;
            }
            const remaining = deadlineAt - Date.now();
            if (remaining <= 0) break;
            const review = member.reviewOfferedInTurn ? undefined : member.review;
            const shared = research.state().budget;
            const trainExhausted = shared.officialQuotaExhausted || shared.evaluations >= budget.maxEvaluations;
            if (turn > 0 && !review && trainExhausted && !config.continueAfterTrainBudget) break;
            const remainingWork = trainExhausted
              ? 'Train capacity is exhausted. Review another peer’s candidate, run local checks and publish concrete findings.'
              : 'Check updates, review or build on promising peers’ work, and propose the next evidence-backed improvement.';
            const prompt = turn === 0
              ? `You are ${label}. Team objective: ${config.goal}\n${context.input.prompt}\nRead the project task statement and the board, claim an open direction and work toward a first testable patch promptly.`
              : remainingWork;
            const interrupting = new Error('Peer interrupt pending before dispatch.');
            try {
              await runInput(runtime, peer.id, review ? `${prompt}\n\n${reviewNotice(review)}` : prompt, {
                requestId: `${label}-turn-${++turn}`, timeoutMs: remaining, signal: peerSignal,
                beforeSend() {
                  if (member.interrupt) throw interrupting;
                  if (review) member.reviewOfferedInTurn = true;
                },
              });
              settledFailures = 0;
              if (review && config.reviewDelivery === 'turn-boundary') {
                research.event('peer.review-notice', { agentId: peer.id, ...review, detail: `regular turn ${turn} settled` });
              }
            } catch (error) {
              const code = (error as { code?: string }).code;
              if (config.round && code === 'input_failed' && settledFailures < 2 && !peerSignal.aborted) {
                settledFailures++;
                research.event('peer.turn-retry', { agentId: peer.id, detail: `regular turn ${turn} failed; continuing the native session` });
                await delay(settledFailures * 1000, undefined, { signal: peerSignal });
              } else if (!member.interrupt || (error !== interrupting && code !== 'input_aborted')) throw error;
            }
            if (!peerSignal.aborted && !research.stopReason()) await delay(750, undefined, { signal: peerSignal });
          }
        } catch (error) {
          if (!peerSignal.aborted) research.event('peer.turn-ended', { agentId: peer.id, detail: (error as Error).message.slice(0, 250) });
        }
      }));
      workEndedAt = Date.now();
      const shared = research.state().budget;
      searchEnd = research.stopReason() ?? (context.signal.aborted ? 'stopped' : controller.signal.aborted ? 'deadline' :
        !config.continueAfterTrainBudget && (shared.officialQuotaExhausted || shared.evaluations >= budget.maxEvaluations) ? 'evaluation-budget' : 'workers-settled');
      if (searchEnd === 'workers-settled' && budget.maxModelRequests !== undefined) {
        const attempts = await readdir(join(context.outputDir, runtime.id, 'model-trace')).catch(() => []);
        if (attempts.length >= budget.maxModelRequests) searchEnd = 'model-request-budget';
      }
      if (!controller.signal.aborted) controller.abort(searchEnd);
      research.event('research.stopped', { detail: searchEnd });
      // The host owns the judge independently of the Runtime. Stop native work
      // while the last admitted train call settles under its own deadline.
      [close] = await Promise.all([
        runtime.close({ timeoutMs: 55_000 }).catch(() => undefined),
        research.drained(),
      ]);
      searchEnd = research.stopReason() ?? searchEnd;
      research.close();
      if (searchEnd === 'train-outcome-unknown') {
        throw new Error('A train result is unknown. Inspect its candidate and official job before starting another evaluation.');
      }
      selected = research.selection();
      if (selected && !context.signal.aborted) {
        status = 'final evaluation';
        if (config.round) {
          research.event('final.waiting', { agentId: selected.agentId, candidate: selected.id });
          const waitSignal = AbortSignal.any([context.signal, AbortSignal.timeout((config.evaluationTimeoutMs ?? 190_000) + (config.closeTimeoutMs ?? 240_000) + 35_000)]);
          await acquireJudge('final', waitSignal);
        }
        finalStartedAt = Date.now();
        research.event('final.selected', { agentId: selected.agentId, candidate: selected.id });
        const finalSignal = AbortSignal.any([context.signal, AbortSignal.timeout(config.closeTimeoutMs ?? 240_000)]);
        final = await withDeadline(finalSignal, () => config.evaluator.final(research.patch(selected!), finalSignal));
        dropJudge();
        finalEndedAt = Date.now();
        const verdict = readFinalEvaluation(final);
        const evidence = verdict?.evidence as { payload?: { digest?: string }; summary?: string } | undefined;
        research.event('final.returned', { agentId: selected.agentId, candidate: selected.id,
          score: verdict?.score, payloadDigest: evidence?.payload?.digest,
          detail: evidence?.summary ?? verdict?.status ?? 'unverified evaluator result' });
      }
    } catch (failure) {
      error = failure instanceof Error ? failure.message.slice(0, 500) : 'Research failed';
      if (!runtime! && runtimeAttempted && failure instanceof Error && failure.name === 'ResourceError') {
        initFailure = failure as typeof initFailure;
      }
      if (runtime!) research.event(finalStartedAt === null ? 'run.failed' : 'final.failed', {
        ...(selected ? { agentId: selected.agentId, candidate: selected.id } : {}), detail: error,
      });
    } finally {
      cleanupStartedAt = Date.now();
      workEndedAt ??= workStartedAt === null ? null : cleanupStartedAt;
      finalEndedAt ??= finalStartedAt === null ? null : cleanupStartedAt;
      clearTimeout(deadline);
      controller.abort('closing');
      research.close();
      if (runtime! && !close) {
        status = 'cleaning up';
        research.event('run.cleaning');
        close = await runtime.close({ timeoutMs: 55_000 }).catch(() => undefined);
      }
      observation?.close();
      judgeCleanup = await cleanupJudge();
      if (judgeCleanup === 'complete') dropJudge();
      if (runtime!) research.event('run.cleanup', {
        detail: `Runtime ${close?.cleanup ?? 'pending'}; evaluator ${judgeCleanup}`,
      });
    }
    const best = research.best();
    const peers = research.state().peers;
    const traceDirectory = runtime! ? join(context.outputDir, runtime.id) : null;
    const runtimeReceipt = close?.reportPath ?? initFailure?.reportPath ?? null;
    const runtimeReport = runtimeReceipt ? await readFile(runtimeReceipt, 'utf8').then(text => JSON.parse(text)).catch(() => null) : null;
    const usage = traceDirectory ? await modelUsage(traceDirectory, peers) : null;
    const finalEvaluation = readFinalEvaluation(final);
    const accepted = finalEvaluation?.status === 'valid' && finalEvaluation.meetsObjective !== false;
    const reason = context.signal.aborted ? 'stopped'
      : error ? searchEnd === 'train-outcome-unknown' ? searchEnd : finalStartedAt === null ? 'research-error' : 'final-error'
      : !best ? 'no-valid-candidate'
      : journalError ? 'trace-write-failed'
      : !finalEvaluation || finalEvaluation.status === 'unknown' ? 'final-unconfirmed'
      : finalEvaluation.status === 'rejected' ? 'final-rejected'
      : !accepted ? 'objective-unmet'
      : searchEnd;
    const runtimeCleanup = close?.cleanup ?? initFailure?.cleanup ?? (runtimeAttempted ? 'pending' : 'complete');
    const record = join(context.outputDir, 'research-result.json');
    const result = {
      schemaVersion: 1, runId: context.runId, runtimeId: runtime!?.id ?? initFailure?.runtimeId ?? null, goal: config.goal, budget, searchEnd,
      timing: { startingAt, peersReadyAt, workScheduledAt, workStartedAt, deadlineAt, workEndedAt, finalStartedAt, finalEndedAt,
        cleanupStartedAt, completedAt: Date.now() },
      executor: executorKind,
      initial: { digest: context.initial.digest, files: context.initial.fileCount },
      model: { provider: config.model.provider, id: config.model.model, usage, trace: runtimeReport?.modelTrace ?? null, cost: 'unknown' },
      peers, candidates: research.candidates(), best: best ?? null, selected: selected ?? null, final, finalEvaluation: finalEvaluation ?? null, journalError, error,
      record, judge: config.evaluator.evidence?.() ?? null, traceDirectory,
      cleanup: { runtime: runtimeCleanup, judge: judgeCleanup, runtimePending: close?.pending ?? runtimeReport?.pending ?? [],
        runtimeReceipt, runtimeInitializationDetails: initFailure?.details ?? null },
    };
    await mkdir(context.outputDir, { recursive: true, mode: 0o700 });
    await writeFile(record + '.next', JSON.stringify(result, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(record + '.next', record);
    const outcome = context.signal.aborted ? 'cancelled' : error || !best || !accepted || journalError ? 'failed' : 'completed';
    return {
      outcome, reason, result: encode(result),
      acceptance: encode({ status: outcome === 'completed' ? 'verified' : finalEvaluation?.status === 'rejected' || finalEvaluation?.meetsObjective === false
        ? 'rejected' : 'unverified', final: finalEvaluation ?? null }),
      artifacts: [...research.candidates().map(candidate => ({ path: candidate.path, sha256: candidate.sha256 })), { path: record }],
      cleanup: { status: runtimeCleanup === 'complete' && judgeCleanup === 'complete' ? 'complete' : 'pending',
        ...(close?.pending.length ? { pending: encode(close.pending) } : {}) },
    };
  },
} satisfies Harness;
