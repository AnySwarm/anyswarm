import type { JsonValue } from '@anyswarm/core';
import type { FinalEvaluation } from './research-service.js';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ProjectPreflightError } from '@anyswarm/core';
import { defaultResearchConnection, demoCloseTimeoutMs, demoGoal, frontierBudget, frontierHome, modelConfigurationError, modelFromEnvironment, type ResearchConfiguration } from './config.js';
import { command, requireSuccess } from './process.js';
import { defaultFrontierTask, digest, FrontierRun, frontierFinalTime, frontierSubmission, frontierTaskContract, frontierTrainTime, frontierValidFinalSummary,
  type FrontierComparisonTask, type FrontierPaths, type FrontierTaskContract } from './frontiercs2.js';
import { loadPrepared, resourcePlan, starterPath } from './prepare.js';

export function frontierTrainEvaluation(returned: Record<string, unknown>, task = defaultFrontierTask.id) {
  const observed = returned.raw_score;
  const score = typeof observed === 'number' && Number.isFinite(observed) ? observed : null;
  const measured = task === 'babble_anti_unification'
    ? Array.isArray(returned.compression_ratio) && returned.compression_ratio.length === 5 &&
      Array.isArray(returned.runtime_seconds) && returned.runtime_seconds.length === 5
    : score !== null && score > 0;
  return {
    valid: score !== null && score >= 0 && measured && !returned.rejected && !returned.failure &&
      (task !== 'bbq_packet_scheduling' || returned.dev_valid_fraction === 1),
    score,
    feedback: returned as JsonValue,
  };
}

export function frontierFinalEvaluation(result: Awaited<ReturnType<FrontierRun['finish']>>, targetScore?: number,
  task = defaultFrontierTask.id): FinalEvaluation {
  const values = new Map(result.verdict.result?.values?.map(({ name, value }) => [name, value]));
  const reportedScore = values.get('score');
  const score = typeof reportedScore === 'number' && Number.isFinite(reportedScore) ? reportedScore : null;
  const reportedSummary = values.get('summary');
  const summary = typeof reportedSummary === 'string' ? reportedSummary : null;
  const beatsReference = values.get('beats_reference');
  const evidence = { record: result.record, payload: result.submission.payload, summary,
    beatsReference: beatsReference === 1 ? true : beatsReference === 0 ? false : null };
  const metrics = values.get('private_metrics') as { rejected?: unknown } | undefined;
  const candidateRejected = summary?.startsWith('invalid candidate:') || summary === 'Invalid patch submission' || !!metrics?.rejected ||
    summary?.endsWith('correctness check failed') || result.correctness === false ||
    (task === 'babble_anti_unification' && score === 0 && values.get('status') !== 'failed' && !!summary &&
      !frontierValidFinalSummary(task, summary) && !/evaluation failed|reference|immutable input-cost/.test(summary));
  if (candidateRejected) return { status: 'rejected', score, meetsObjective: false, evidence };
  if (score === null || values.has('failure') || !frontierValidFinalSummary(task, summary) ||
      (task === 'bbq_packet_scheduling' && result.correctness !== true)) {
    return { status: 'unknown', score: null, meetsObjective: null, evidence };
  }
  return { status: 'valid', score, meetsObjective: targetScore === undefined ? null : score >= targetScore, evidence };
}

export interface FrontierConfiguration extends ResearchConfiguration {
  frontierStateDir: string;
  preparedWorker?: string;
  controllerWorkers?: number;
  taskContract?: FrontierTaskContract;
  pumpkinContainerd?: FrontierPaths['containerd'];
}

type FrontierOptions = Partial<Pick<ResearchConfiguration,
  'budget' | 'model' | 'goal' | 'executor' | 'image' | 'sandbox' | 'sandboxProvider' | 'connection' | 'continueAfterTrainBudget' | 'targetScore' |
  'reviewDelivery' | 'piThinkingLevel' | 'filePolicy' | 'round'>> &
  { home?: string; controllerWorkers?: number; task?: FrontierComparisonTask; pumpkinContainerd?: FrontierPaths['containerd'] };

export function frontierDemo(options: FrontierOptions = {}): FrontierConfiguration {
  const { home: stateDir = frontierHome(), executor, image, sandbox: worker, connection, task, pumpkinContainerd, ...settings } = options;
  const home = resolve(stateDir);
  const defaults = defaultResearchConnection({ executor, image, sandbox: worker, connection });
  const contract = frontierTaskContract(task);
  if ((task === undefined) !== (pumpkinContainerd === undefined)) {
    throw new TypeError('The pinned comparison tasks require one dedicated local Pumpkin containerd and BuildKit configuration.');
  }
  const budget = frontierBudget(settings.budget ?? (task === undefined ? undefined : { workers: 4, workMs: 720_000, maxEvaluations: contract.trainCalls }));
  const trainTime = frontierTrainTime(contract);
  const finalTime = frontierFinalTime(contract);
  const closeTimeoutMs = Math.max(demoCloseTimeoutMs, finalTime + 5000);
  const { controllerWorkers } = settings;
  if (controllerWorkers !== undefined &&
    (!Number.isSafeInteger(controllerWorkers) || controllerWorkers < 0 || controllerWorkers > budget.workers)) {
    throw new TypeError('controllerWorkers must be a whole number between 0 and budget.workers');
  }
  const model = settings.model ?? modelFromEnvironment();
  const { sandbox } = defaults;
  // The official bridge starts before the Workers. Budget startup, one active
  // judge at the stop boundary, final and cleanup independently of research.
  const setupSeconds = 360;
  const settleSeconds = Math.ceil((trainTime + finalTime + closeTimeoutMs) / 1000);
  const lifetimeSeconds = setupSeconds + Math.ceil(budget.workMs / 1000) + settleSeconds;
  let frontier: FrontierRun | undefined;
  let ready: Awaited<ReturnType<typeof loadPrepared>> | undefined;
  return {
    ...defaults, ...settings, model, restrictNetwork: true, direction: 'max', budget,
    goal: settings.goal ?? (contract.id === defaultFrontierTask.id ? demoGoal : `Solve the official FrontierCS-2 ${contract.id} task described in README.md. Follow the permitted edit scope and use the shared research Service for official public train feedback.`),
    sandbox: { ...sandbox, timeoutSeconds: sandbox.timeoutSeconds ?? lifetimeSeconds },
    frontierStateDir: home,
    taskContract: contract,
    pumpkinContainerd,
    targetPath: starterPath(home, contract),
    requiredFiles: contract.id === defaultFrontierTask.id ? ['README.md', 'include/binaryfusefilter.h'] : ['README.md'],
    maxPatchBytes: contract.submissionBytes - 1536,
    async validateStarter(initial) {
      ready = await loadPrepared(home, contract, pumpkinContainerd);
      const tracked = requireSuccess(await command('git', ['ls-files', '-z', '--', '.'],
        { cwd: ready.starter, timeoutMs: 5000 }), 'Read tracked FrontierCS-2 starter files').split('\0').filter(Boolean);
      const captured = new Map(initial.manifest.map(file => [file.path, file.sha256]));
      const expected = await Promise.all(tracked.map(async file => [file, digest(await readFile(join(ready!.starter, file)))] as const));
      if (captured.size !== expected.length || expected.some(([path, hash]) => captured.get(path) !== hash)) {
        throw new ProjectPreflightError('AUTORESEARCH_STARTER_CHANGED', 'Use the prepared, unchanged FrontierCS-2 starter. Remove --cwd when running the FrontierCS-2 configuration.');
      }
    },
    evaluationTimeoutMs: trainTime + 25_000,
    closeTimeoutMs,
    evaluator: {
      async start(directory, signal) {
        const problem = modelConfigurationError(model, defaults.executor);
        if (problem) throw new ProjectPreflightError('AUTORESEARCH_MODEL_REQUIRED', problem);
        ready ??= await loadPrepared(home, contract, pumpkinContainerd);
        frontier = new FrontierRun(ready.paths, join(directory, 'pumpkin'));
        await frontier.start(lifetimeSeconds, signal, undefined, budget.maxEvaluations);
        if (frontier.imageId !== ready.saved.bridgeImage || JSON.stringify(frontier.judges) !== JSON.stringify(ready.saved.judges)) {
          throw new Error('Pumpkin image identity changed after preparation. Run prepare again.');
        }
      },
      async train(patch, signal, admitted) {
        const receipt = await frontier!.train(frontierSubmission(patch, contract.submissionBytes), signal, admitted);
        if (receipt.quotaExhausted) return { valid: false, score: null, feedback: receipt.returned as JsonValue, quotaExhausted: true };
        return { ...frontierTrainEvaluation(receipt.returned, contract.id), payload: receipt.payload };
      },
      async final(patch, signal) {
        return frontierFinalEvaluation(await frontier!.finish(frontierSubmission(patch, contract.submissionBytes), signal), settings.targetScore, contract.id);
      },
      async close() { return frontier ? await frontier.close() : 'complete'; },
      evidence() {
        return {
          reference: ready?.saved.referenceRecord ?? null, record: frontier?.record ?? null, bridgeImage: frontier?.imageId ?? null,
          judges: frontier?.judges ?? null, grants: frontier?.grants ?? null, cleanup: frontier?.cleanupEvidence ?? null,
          benchmark: ready?.saved.revision ?? null, pumpkin: ready?.saved.pumpkin ?? null, task: contract.id,
          resources: resourcePlan(budget, sandbox, controllerWorkers, contract),
        };
      },
    },
  };
}
