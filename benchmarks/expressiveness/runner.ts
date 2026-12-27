import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Agent, AgentPort, Medium } from '@anyswarm/core/build';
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

/** Delayed operations use the old caller's actual credential and the expired port. */
function delayedWrites() {
  const ports = new Map<string, { port: AgentPort; context: Promise<Medium | undefined> }>();
  const passwords = new Map<string, string>();
  return {
    remember(port: AgentPort) {
      ports.set(port.self.id, { port, context: port.bindings().then(bs => bs.find(b => b.name === 'context')?.medium) });
    },
    passwords,
    async send(repository: Repository, actor: Agent, successor?: Agent): Promise<GitProof['late']> {
      const at = Date.now();
      const before = await repository.head();
      let code: string | undefined;
      if (successor) {
        const saved = ports.get(actor.id);
        const medium = await saved?.context;
        if (!saved || !medium) throw Error('No old context authority');
        try {
          await saved.port.invoke(medium, 'claim', { task: 'late-write' }, { requestId: 'late-intent' });
          code = 'ACCEPTED';
        } catch (error) {
          code = (error as { code?: string }).code;
        }
      }
      const password = passwords.get(actor.id);
      if (!password) throw Error('No expired Git credential');
      const auth = Buffer.from(actor.id + ':' + password).toString('base64');
      const response = await fetch(repository.url + '/git-receive-pack', {
        method: 'POST', body: '0000', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'authorization': 'Basic ' + auth, 'content-type': 'application/x-git-receive-pack-request' },
      });
      await response.body?.cancel();
      if (response.status !== 401 || (successor && code !== 'DENIED') || await repository.head() !== before)
        throw Error('Stale authority or ambiguous external effect');
      return { actor: actor.id, successor: successor?.id, at, http: response.status, port: code };
    },
  };
}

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
          if (id === 'FG' && event.kind === 'push' && event.accepted && event.acquired?.includes('recover'))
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
        await repository!.recoverLock('recover', holder.id);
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
      durationMs: plan.durationMs, model, effort, dropFirstWriteReply: id === 'FL', captureCommands: usesGit(id),
      delayWrite: id === 'FA' ? late.remember : undefined,
      trace,
      async prepare({ agent, lease, signal }) {
        if (repository && git) {
          const token = repository.authorize(agent.id);
          if (id === 'FG' || id === 'FA') late.passwords.set(agent.id, token);
          const cmd = cloneCommand(repository.url, agent.id, token);
          const head = (await commandLines(environment, lease, cmd, signal)).at(-1);
          if (!head || head !== await repository.head() && !git.events.some(e => e.accepted && e.after === head))
            throw Error('Unverified clone');
          git.clones.push({ agent: agent.id, at: Date.now(), head });
        } else if (id.startsWith('P')) {
          pairHeads.push(await preparePair(environment, lease, signal, plan.environment === 'worktree'));
        } else if (id === 'L2') {
          await commandLines(environment, lease, { command: '/bin/mkdir', args: ['solution'] }, signal);
        }
      },
      async betweenTurns({ agent, lease, signal }) {
        if (id !== 'L2') return;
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
