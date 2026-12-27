import type { Sample } from '../runner.js';
import { expect } from './types.js';

/** Require independent terminal observations in addition to the supervisor's release facts. */
export function verifyWorkspace(sample: Sample, archive: string, image?: string) {
  const { plan, run, workspace, pairHeads } = sample;
  if (plan.id.startsWith('P')) {
    expect(pairHeads.length === 2 && pairHeads[0] === pairHeads[1] &&
      /^[a-f0-9]{40}$/.test(pairHeads[0]), 'Worktrees did not start from a common commit');
  }
  if (plan.environment === 'worktree') {
    expect(workspace.sourcePreserved && workspace.initialHead === pairHeads[0] &&
      !workspace.remote.length && !image, 'Original checkout, worktrees, index or refs changed');
    return;
  }
  expect(workspace.imageId === image && !!image && workspace.candidateDigest === archive, 'Wrong installed Worker image');
  const remote = workspace.remote;
  const allocated = remote.filter(item => item.kind === 'allocated');
  expect(allocated.length === run.resources.filter(r => r.status === 'allocated').length &&
    new Set(allocated.map(r => r.identity)).size === allocated.length &&
    new Set(allocated.map(r => r.resourceId)).size === allocated.length, 'Remote inventory missing or reused');
  for (const item of allocated) {
    const lifecycle = remote.filter(r => r.resourceId === item.resourceId && r.identity === item.identity &&
      r.provider === plan.environment + '-environment-v1');
    expect(lifecycle[0]?.kind === 'allocated' && lifecycle.at(-1)?.kind === 'released' &&
      lifecycle.some(r => r.kind === 'stopped') && workspace.absent.includes(item.resourceId), 'Remote disappearance unconfirmed');
  }
  if (plan.environment === 'docker') expect(workspace.networkRemoved, 'Network cleanup missing');
}
