import type { JsonValue } from '@anyswarm/core';
import type { FinalEvaluation } from './research-service.js';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ProjectPreflightError } from '@anyswarm/core';
import { defaultResearchConnection, demoCloseTimeoutMs, demoGoal, frontierBudget, frontierHome, modelConfigurationError, modelFromEnvironment, type ResearchConfiguration } from './config.js';
import { command, requireSuccess } from './process.js';
import { digest, FrontierRun, frontierFinalTimeMs, frontierSubmission, judgeTimeMs } from './frontiercs2.js';
import { loadPrepared, resourcePlan, starterPath } from './prepare.js';

export function frontierTrainEvaluation(returned: Record<string, unknown>) {
  const observed = returned.raw_score;
  const score = typeof observed === 'number' && Number.isFinite(observed) ? observed : null;
  return {
    // This task's valid benchmark score is strictly positive. Some construction
    // failures return only a zero score and omit both failure and rejected.
    valid: score !== null && score > 0 && !returned.rejected && !returned.failure,
    score,
    feedback: returned as JsonValue,
  };
}

export function frontierFinalEvaluation(result: Awaited<ReturnType<FrontierRun['finish']>>, targetScore?: number): FinalEvaluation {
  const values = new Map(result.verdict.result?.values?.map(({ name, value }) => [name, value]));
  const reportedScore = values.get('score');
  const score = typeof reportedScore === 'number' && Number.isFinite(reportedScore) ? reportedScore : null;
  const reportedSummary = values.get('summary');
  const summary = typeof reportedSummary === 'string' ? reportedSummary : null;
  const beatsReference = values.get('beats_reference');
  const evidence = { record: result.record, payload: result.submission.payload, summary,
    beatsReference: beatsReference === 1 ? true : beatsReference === 0 ? false : null };
  if (summary?.startsWith('invalid candidate:')) return { status: 'rejected', score, meetsObjective: false, evidence };
  if (score === null || !(summary === 'strict PASS' || summary?.startsWith('valid;'))) {
    return { status: 'unknown', score: null, meetsObjective: null, evidence };
  }
  return { status: 'valid', score, meetsObjective: targetScore === undefined ? null : score >= targetScore, evidence };
}

export interface FrontierConfiguration extends ResearchConfiguration {
  frontierStateDir: string;
  preparedWorker?: string;
  controllerWorkers?: number;
}

type FrontierOptions = Partial<Pick<ResearchConfiguration,
  'budget' | 'model' | 'goal' | 'executor' | 'image' | 'sandbox' | 'sandboxProvider' | 'connection' | 'continueAfterTrainBudget' | 'targetScore'>> &
  { home?: string; controllerWorkers?: number };

export function frontierDemo(options: FrontierOptions = {}): FrontierConfiguration {
  const { home: stateDir = frontierHome(), executor, image, sandbox: worker, connection, ...settings } = options;
  const home = resolve(stateDir);
  const defaults = defaultResearchConnection({ executor, image, sandbox: worker, connection });
  const budget = frontierBudget(settings.budget);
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
  const settleSeconds = Math.ceil((judgeTimeMs + frontierFinalTimeMs + demoCloseTimeoutMs) / 1000);
  const lifetimeSeconds = setupSeconds + Math.ceil(budget.workMs / 1000) + settleSeconds;
  let frontier: FrontierRun | undefined;
  let ready: Awaited<ReturnType<typeof loadPrepared>> | undefined;
  return {
    ...defaults, ...settings, model, restrictNetwork: true, goal: settings.goal ?? demoGoal, direction: 'max', budget,
    sandbox: { ...sandbox, timeoutSeconds: sandbox.timeoutSeconds ?? lifetimeSeconds },
    frontierStateDir: home,
    targetPath: starterPath(home),
    requiredFiles: ['README.md', 'include/binaryfusefilter.h'],
    async validateStarter(initial) {
      ready = await loadPrepared(home);
      const tracked = requireSuccess(await command('git', ['ls-files', '-z', '--', '.'],
        { cwd: ready.starter, timeoutMs: 5000 }), 'Read tracked FrontierCS-2 starter files').split('\0').filter(Boolean);
      const captured = new Map(initial.manifest.map(file => [file.path, file.sha256]));
      const expected = await Promise.all(tracked.map(async file => [file, digest(await readFile(join(ready!.starter, file)))] as const));
      if (captured.size !== expected.length || expected.some(([path, hash]) => captured.get(path) !== hash)) {
        throw new ProjectPreflightError('AUTORESEARCH_STARTER_CHANGED', 'Use the prepared, unchanged FrontierCS-2 starter. Remove --cwd when running the FrontierCS-2 configuration.');
      }
    },
    evaluationTimeoutMs: judgeTimeMs + 25_000,
    closeTimeoutMs: demoCloseTimeoutMs,
    evaluator: {
      async start(directory, signal) {
        const problem = modelConfigurationError(model, defaults.executor);
        if (problem) throw new ProjectPreflightError('AUTORESEARCH_MODEL_REQUIRED', problem);
        ready ??= await loadPrepared(home);
        frontier = new FrontierRun(ready.paths, join(directory, 'pumpkin'));
        await frontier.start(lifetimeSeconds, signal, undefined, budget.maxEvaluations);
        if (frontier.imageId !== ready.saved.bridgeImage || JSON.stringify(frontier.judges) !== JSON.stringify(ready.saved.judges)) {
          throw new Error('Pumpkin image identity changed after preparation. Run prepare again.');
        }
      },
      async train(patch, signal, admitted) {
        const receipt = await frontier!.train(frontierSubmission(patch), signal, admitted);
        return { ...frontierTrainEvaluation(receipt.returned), payload: receipt.payload };
      },
      async final(patch, signal) {
        return frontierFinalEvaluation(await frontier!.finish(frontierSubmission(patch), signal), settings.targetScore);
      },
      async close() { return frontier ? await frontier.close() : 'complete'; },
      evidence() {
        return {
          reference: ready?.saved.referenceRecord ?? null, record: frontier?.record ?? null, bridgeImage: frontier?.imageId ?? null,
          judges: frontier?.judges ?? null, grants: frontier?.grants ?? null, cleanup: frontier?.cleanupEvidence ?? null,
          benchmark: ready?.saved.revision ?? null, pumpkin: ready?.saved.pumpkin ?? null,
          resources: resourcePlan(budget, sandbox, controllerWorkers),
        };
      },
    },
  };
}
