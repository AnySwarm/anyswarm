import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectFor } from './campaign.js';
import { verifyAdoption, type Selector } from './checks/adoption.js';
import { audit } from './checks/audit.js';
import { verifyExchange, verifyLoop, verifyLostReply } from './checks/board.js';
import { evaluateCommand } from './checks/command.js';
import { verifyRounds } from './checks/continuous.js';
import { verifyGit, evaluateGit } from './checks/git.js';
import { verifyKnowledge, verifyRecoveryPlans, knowledgeAssessment } from './checks/knowledge.js';
import { verifyObjects } from './checks/objects.js';
import { verifyResearch } from './checks/research.js';
import { teamCandidate, verifyTeams } from './checks/teams.js';
import { verifyTransport } from './checks/transport.js';
import { expect, type Evidence } from './checks/types.js';
import { verifyWorkspace } from './checks/workspace.js';
import { recheck, type Evaluation } from './products.js';
import type { Sample } from './runner.js';
import { usesGit } from './sample.js';
import { loadSample, type TrialEntry } from './seal.js';

type Verdict = 'PASS' | 'FAIL' | 'NOT OBSERVED' | 'INCONCLUSIVE' | 'NOT RUN' | 'BLOCKED';
interface Finding { check: string; expected: string; actual: unknown; verdict: Verdict; evidence: string; }
export interface Result {
  id: string;
  experiment: string;
  verdict: Verdict;
  findings: Finding[];
  seal?: string;
  contention?: boolean;
}

function usage(sample: Sample) {
  const { run, requests } = sample;
  const measured = requests.filter(r => r.usage);
  return {
    backend: run.backend, environment: sample.plan.environment, provider: sample.provider, model: run.model, effort: run.effort,
    start: run.startedAt, ended: run.endedAt, workLimitMs: run.durationMs,
    requests: requests.length, exchanges: new Set(requests.map(r => r.exchange)).size,
    retries: requests.filter(r => r.attempt > 1).length, confirmed: requests.filter(r => r.status === 'completed').length,
    responses: [...new Set(requests.map(r => r.responseModel).filter(Boolean))],
    metered: measured.length,
    input: measured.reduce((n, r) => n + r.usage!.input_tokens, 0),
    output: measured.reduce((n, r) => n + r.usage!.output_tokens, 0),
    cached: measured.reduce((n, r) => n + (r.usage!.cached_tokens ?? 0), 0),
    turns: run.events.filter(e => e.type === 'input').length,
    sessions: new Set(run.events.filter(e => e.type === 'session').map(e => e.sessionId)).size,
    effects: run.events.filter(e => e.type === 'event' && e.name === 'native.effect').length,
    tools: [...new Set(requests.flatMap(r => r.tools))].sort(),
  };
}

export async function verifyRules(sample: Sample, evidence: Evidence, directory: string) {
  const id = sample.plan.id;
  if (id.startsWith('P') || id === 'B') verifyExchange(id === 'B' ? 'board' : 'pair', evidence);
  else if (id === 'L0' || id === 'L1') verifyLoop(id === 'L1', evidence);
  else if (id === 'FL') {
    expect(sample.run.dropped, 'NOT_OBSERVED: Reply loss did not occur');
    verifyLostReply(evidence, sample.run.dropped);
  } else if (id === 'S') {
    verifyKnowledge(evidence);
    await verifyRecoveryPlans(knowledgeAssessment(evidence));
  } else if (id === 'T') {
    verifyTeams(evidence);
    const author = evidence.calls.find(c => c.name === 'team_complete' && !c.code &&
      (c.input as { id: string }).id === 'summary')!.agent;
    expect(evidence.files.some(f => f.agent === author && f.path === 'report.mjs' &&
      f.content === teamCandidate(evidence)), 'Final command does not match the author’s stopped worktree');
  }
  else if (id === 'R1' || id === 'R2' || id === 'R3') verifyResearch(id, evidence);
  else if (usesGit(id)) {
    expect(sample.git, 'Missing Git record');
    return verifyGit(id, sample.git, evidence, join(directory, 'tree'));
  } else expect(id === 'L2', 'Unknown Program');
}

function failure(error: unknown) {
  if (!(error instanceof Error)) return 'Unknown verifier error';
  // Child command lines can contain private paths or inputs.
  if ('cmd' in error || 'path' in error || error instanceof SyntaxError) return 'Invalid or missing independent evidence';
  return error.message.slice(0, 200);
}

export async function verifyCase(directory: string, entry: TrialEntry, archive: string,
  config?: Evaluation, seal?: string): Promise<Result> {
  const { plan: { id }, experiment, route } = entry;
  const result: Result = { id, experiment, verdict: 'PASS', findings: [] };
  const record = (check: string, expected: string, actual: unknown, verdict: Verdict, evidence: string) => {
    result.findings.push({ check, expected, actual, verdict, evidence });
    const priority: Verdict[] = ['PASS','NOT RUN','BLOCKED','NOT OBSERVED','INCONCLUSIVE','FAIL'];
    if (priority.indexOf(verdict) > priority.indexOf(result.verdict)) result.verdict = verdict;
  };
  let sample: Sample;
  try {
    const sealed = await loadSample(directory, entry, seal);
    sample = sealed.sample;
    result.seal = sealed.seal;
    record('originals', 'registered Run, native events and deployment', usage(sample), 'PASS', 'seal.json');
  } catch (error) {
    const reason = (error as NodeJS.ErrnoException).code;
    let status: Verdict = 'INCONCLUSIVE';
    if (reason === 'ENOENT') {
      const started = await readFile(join(directory, 'admission.json')).then(() => true, () => false);
      if (!started) status = 'NOT RUN';
    } else if (reason === undefined) status = 'FAIL';
    record('originals', 'intact saved evidence', failure(error), status, 'seal.json');
    return result;
  }
  const image = 'image' in route ? route.image : undefined;
  try {
    verifyWorkspace(sample, archive, image);
    record('workspace', 'resources removed, user state intact',
      { releases: sample.run.resources.filter(r => r.status === 'released').length, absent: sample.workspace.absent.length },
      'PASS', 'trace.jsonl');
  } catch (error) { record('workspace', 'confirmed removal', failure(error), 'INCONCLUSIVE', 'trace.jsonl'); }

  const temporary = await mkdtemp(join(tmpdir(), 'swarm-verify-'));
  try {
    const task = projectFor(id);
    let evidence: Evidence | undefined;
    try {
      evidence = audit(sample.run, sample.requests);
      const proof = verifyTransport(sample, evidence);
      record('execution', 'consistent, stopped, released, scoped native actions', {
        ...proof, outcome: evidence.report.outcome, resources: evidence.report.resources, run: evidence.report.runId,
        calls: evidence.calls.length, denials: evidence.calls.filter(c => c.code).length,
        operations: Object.fromEntries([...new Set(evidence.calls.map(c => c.name))].sort().map(name =>
          [name, evidence!.calls.filter(c => c.name === name).length])),
      }, 'PASS', 'run.json + trace.jsonl');
    } catch (error) { record('execution', 'complete native and Host evidence', failure(error), 'INCONCLUSIVE', 'run.json'); }
    if (usesGit(id)) {
      try {
        await verifyObjects(sample, directory, temporary);
        record('history', 'Git objects match authenticated transitions', {
          head: sample.git!.final, digest: sample.git!.digest, clones: sample.git!.clones.length,
          pushes: sample.git!.events.filter(e => e.kind === 'push' && e.accepted).length,
        }, 'PASS', 'git/team.git + git/events.ndjson');
      } catch (error) { record('history', 'independently materialized Git tree', failure(error), 'FAIL', 'git/team.git'); }
    }
    if (evidence) {
      try {
        const details = await verifyRules(sample, evidence, directory);
        if (details) result.contention = details.contention;
        const rounds = task ? verifyRounds(sample, evidence) : undefined;
        record('rules', 'all ' + id + ' collaboration assertions', { ...details, ...rounds, verified: true },
          'PASS', 'run.json + sample.json');
      } catch (error) {
        const reason = failure(error);
        record('rules', 'all ' + id + ' assertions', reason, reason.startsWith('NOT_OBSERVED:') ? 'NOT OBSERVED' : 'FAIL',
          'run.json + sample.json');
      }
    }
    if (task) {
      if (!config) {
        record('delivery', 'frozen evaluations', 'Missing evaluator', 'BLOCKED', 'evaluations/');
        return result;
      }
      try {
        const results = await recheck(sample, directory, config);
        for (const r of results) {
          record('score/' + r.key, 'complete official roster, no score threshold', r,
            r.official.verified ? 'PASS' : 'INCONCLUSIVE', 'evaluations/' + r.key + '/receipt-integrity.json');
        }
        const built = results.filter(r => r.businessPassed);
        record('business', 'at least one designated delivery passes all three cases', built.map(r => r.key),
          built.length ? 'PASS' : 'FAIL', 'evaluations/');
        if (evidence && result.findings.find(f => f.check === 'rules')?.verdict === 'PASS') {
          const selector: Selector | undefined = await readFile(join(directory, 'adoption.json'), 'utf8')
            .then(s => JSON.parse(s), error => { if (error.code !== 'ENOENT') throw error; });
          if (!selector) record('adoption', 'a witnessed functional change', 'No vector identified', 'NOT OBSERVED', 'adoption.json');
          else {
            const proof = await verifyAdoption(sample, evidence, directory, temporary, selector, config.python);
            expect(built.some(d => !d.agent || d.agent === proof.receiver), 'Adopting member did not deliver a 3/3 build');
            record('adoption', 'old failed, new and final matched reference', proof, 'PASS', 'adoption.json + frozen sources');
          }
        }
      } catch (error) { record('delivery', 'consistent evaluations and transfer', failure(error), 'INCONCLUSIVE', 'evaluations/'); }
    } else if ((id === 'T' && evidence) || usesGit(id)) {
      try {
        expect(image, 'Evaluator image is required');
        const counts = id === 'T' ? await evaluateCommand(evidence!, image) :
          await evaluateGit(id, join(directory, 'tree'), image);
        record('business', 'all independent checks', counts, counts.passed === counts.total ? 'PASS' : 'FAIL',
          id === 'T' ? 'sample.json' : 'tree/');
      } catch (error) { record('business', 'independent sandbox result', failure(error), 'INCONCLUSIVE', 'sample.json'); }
    }
    return result;
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
