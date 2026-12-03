import type { JsonValue } from '@anyswarm/core';
import { join } from 'node:path';
import { defaultResearchConnection, demoCloseTimeoutMs, demoGoal, kimiModel, type ResearchConfiguration } from './config.js';
import { FrontierRun, frontierFinalTimeMs, frontierSubmission, judgeTimeMs } from './frontiercs2.js';
import { loadPrepared, resourcePlan } from './prepare.js';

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

export async function frontierDemo() {
  const ready = await loadPrepared().catch(() => { throw new Error('Prepare the pinned demo first with anyswarm -u autoresearch --cmd /prepare.'); });
  const { budget, paths, saved, starter } = ready;
  const defaults = defaultResearchConnection();
  const model = kimiModel();
  let frontier: FrontierRun | undefined;
  const configuration: ResearchConfiguration = {
    ...defaults, model, restrictNetwork: true, goal: demoGoal, direction: 'max', budget,
    sandbox: { ...defaults.sandbox, timeoutSeconds: Math.ceil((budget.workMs + demoCloseTimeoutMs) / 1000) + 60 },
    targetPath: starter,
    requiredFiles: ['README.md', 'include/binaryfusefilter.h'],
    evaluationTimeoutMs: judgeTimeMs + 25_000,
    closeTimeoutMs: demoCloseTimeoutMs,
    evaluator: {
      async start(directory, signal) {
        frontier = new FrontierRun(paths, join(directory, 'pumpkin'));
        await frontier.start(Math.ceil((budget.workMs + frontierFinalTimeMs) / 1000), signal);
        if (frontier.imageId !== saved.bridgeImage || JSON.stringify(frontier.judges) !== JSON.stringify(saved.judges)) {
          throw new Error('Pumpkin image identity changed after preparation');
        }
      },
      async train(patch, signal, admitted) {
        const receipt = await frontier!.train(frontierSubmission(patch), signal, admitted);
        return frontierTrainEvaluation(receipt.returned);
      },
      async final(patch, signal) {
        return await frontier!.finish(frontierSubmission(patch), signal) as unknown as JsonValue;
      },
      async close() { return frontier ? await frontier.close() : 'complete'; },
      evidence() {
        return { reference: saved.referenceRecord, record: frontier?.record ?? null, bridgeImage: frontier?.imageId ?? null, judges: frontier?.judges ?? null,
          benchmark: saved.revision, pumpkin: saved.pumpkin, resources: resourcePlan(budget) };
      },
    },
  };
  return { configuration, starter };
}
