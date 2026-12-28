import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { delayedWrites } from './interventions.js';
import { campaign, projectFor, type Case, type Project } from './campaign.js';
import { checkpoint, sourceDigest } from './checkpoint.js';
import { runTrial, type RunEvidence } from './driver.js';
import { teamRepository } from './git/server.js';
import type { GitProof } from './git/proof.js';
import { cloneCommand, gitSeed } from './git/team.js';
import { restrictTcp } from './network.js';
import { commandLines, preparePair, provision, type WorkspaceConfig, type WorkspaceProof } from './provision.js';
import { trialRoute, type RequestReceipt } from './route.js';
import { application, describeTrial, usesGit } from './sample.js';

export interface Deployment extends WorkspaceConfig {
  traffic: 'model' | 'controlled';
  provider: string;
  model: string;
  effort: string;
  upstream: string;
  headers: Record<string, string>;
  projects?: Partial<Record<Project, string>>;
}

export interface Sample {
  plan: ReturnType<typeof describeTrial>;
  provider: string;
  requests: RequestReceipt[];
  run: RunEvidence;
  workspace: WorkspaceProof;
  pairHeads: string[];
  checkpoints: { agent: string; digest: string; at: number }[];
  git?: GitProof;
}

export function imageFor(id: Case, config: Deployment) {
  const task = projectFor(id);
  const image = task ? config.projects?.[task] : config.image;
  if (!image && campaign[id].environment !== 'worktree') throw Error('Missing Worker image for this task');
  return image;
}

type Repository = Awaited<ReturnType<typeof teamRepository>>;

export async function runSample(id: Case, config: Deployment, directory: string, candidateDigest: string): Promise<Sample> {
  const plan = describeTrial(id);
  const { provider, model, effort } = config;
  const requests: RequestReceipt[] = [];
  const pairHeads: string[] = [];
  const checkpoints: Sample['checkpoints'] = [];
  const workspace = await provision(plan.environment, directory, { ...config, image: imageFor(id, config) });
  const trace = (entry: unknown) => appendFileSync(join(directory, 'trace.jsonl'), JSON.stringify(entry) + '\n', { mode: 0o600 });
  const late = delayedWrites();
  const claimed = Promise.withResolvers<string>();
  let git: GitProof | undefined;
  let repository: Repository | undefined;
  let route: Awaited<ReturnType<typeof trialRoute>> | undefined;
  try {
    if (plan.environment !== 'worktree' && workspace.proof.candidateDigest !== candidateDigest)
      throw Error('Worker is not built from this archive');
    route = await trialRoute({
      listen: workspace.listen, upstream: config.upstream, headers: config.headers, model, effort,
      observe(receipt) { requests.push(receipt); trace({ kind: 'request', receipt }); },
    });
    const environment = workspace.connect(Number(new URL(route.baseUrl).port));
    if (usesGit(id)) {
      git = { initial: '', clones: [], events: [], final: '', sealedAt: 0, digest: '' };
      repository = await teamRepository({
        directory: join(directory, 'git'), listen: workspace.listen, ...gitSeed(id),
        observe(event) {
          git!.events.push(event);
          if (plan.recoveryTask && event.kind === 'push' && event.accepted && event.acquired?.includes(plan.recoveryTask))
            claimed.resolve(event.agent);
        },
      });
      git.initial = repository.initial;
      route.signal.addEventListener('abort', () => {
        repository!.seal();
        git!.sealedAt = Date.now();
      }, { once: true });
    }
    const trial = application(id, {
      remaining: route.remainingMs, claimed: claimed.promise,
      async recover(holder) {
        if (!plan.recoveryTask) throw Error('Lock recovery was not declared');
        await repository!.recoverLock(plan.recoveryTask, holder.id);
        git!.late = await late.send(repository!, holder);
      },
      async late(retired, successor) {
        git!.late = await late.send(repository!, retired, successor);
      },
    });
    const ports = [Number(new URL(route.baseUrl).port)];
    if (repository) ports.push(Number(new URL(repository.url).port));
    const run = await runTrial(trial, {
      environment, route, backend: plan.backend, command: restrictTcp(workspace.command, ports), binary: workspace.binary,
      durationMs: plan.durationMs, model, effort, dropFirstWriteReply: plan.intervention === 'drop-reply', captureCommands: usesGit(id),
      delayWrite: plan.intervention === 'defer-write' ? late.intercept : undefined,
      trace,
      async prepare({ agent, lease, signal }) {
        if (repository && git) {
          const token = repository.authorize(agent.id);
          if (plan.intervention === 'stop-holder' || plan.intervention === 'defer-write') late.passwords.set(agent.id, token);
          const cmd = cloneCommand(repository.url, agent.id, token);
          const head = (await commandLines(environment, lease, cmd, signal)).at(-1);
          if (!head || head !== await repository.head() && !git.events.some(e => e.accepted && e.after === head))
            throw Error('Unverified clone');
          git.clones.push({ agent: agent.id, at: Date.now(), head });
        } else if (plan.workspace === 'worktree') {
          pairHeads.push(await preparePair(environment, lease, signal, plan.environment === 'worktree'));
        } else if (plan.workspace === 'checkpoints') {
          await commandLines(environment, lease, { command: '/bin/mkdir', args: ['solution'] }, signal);
        }
      },
      async betweenTurns({ agent, lease, signal }) {
        if (plan.workspace !== 'checkpoints') return;
        const snapshot = await checkpoint(environment, lease, join(directory, 'snapshots'), route!.remainingMs, signal);
        if (snapshot) {
          const delivery = { agent: agent.id, ...snapshot };
          checkpoints.push(delivery);
          trace({ kind: 'snapshot', delivery });
        }
      },
      async stopped(agent) { repository?.revoke(agent.id); },
    });
    writeFileSync(join(directory, 'run.json'), JSON.stringify(run), { mode: 0o600, flag: 'wx' });
    if (repository && git) {
      git.final = await repository.head();
      const tree = join(directory, 'tree');
      await repository.exportTree(tree, git.final);
      git.digest = await sourceDigest(tree);
    }
    return { plan, provider, run, workspace: workspace.proof, requests, pairHeads, checkpoints, git };
  } finally {
    route?.seal();
    try { await repository?.close(); }
    finally {
      try { await route?.close(); }
      finally {
        try { await workspace.close(); }
        finally { trace({ kind: 'workspace', proof: workspace.proof }); }
      }
    }
  }
}
