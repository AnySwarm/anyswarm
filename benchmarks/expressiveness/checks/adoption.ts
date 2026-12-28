import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { projectFor } from '../campaign.js';
import { git } from '../git/hook.js';
import { sha256 } from '../route.js';
import type { Sample } from '../runner.js';
import { withoutPeer, demonstratedChange, type Ablation } from './ablation.js';
import { boardTransfer } from './continuous.js';
import { materialize } from './objects.js';
import { expect, type Evidence } from './types.js';

const exec = promisify(execFile);
type BoardSelector = { kind: 'board'; publication: string; receiver: string };
type GitSelector = { kind: 'git'; basis: string; contribution: string; ablate: Ablation; argv: string[]; stdin: string };
export type Selector = BoardSelector | GitSelector;

async function integration(sample: Sample, e: Evidence, directory: string, temporary: string, s: GitSelector) {
  const proof = sample.git!;
  const repository = join(directory, 'git', 'team.git');
  expect(/^[a-f0-9]{40}$/.test(s.basis) && /^[a-f0-9]{40}$/.test(s.contribution), 'Use full object IDs');
  const commits = proof.events.filter(event => event.kind === 'push' && event.accepted &&
    event.paths?.some(path => path.startsWith('solution/')));
  const peer = commits.find(event => event.after === s.basis);
  const contribution = commits.find(event => event.after === s.contribution);
  expect(peer && contribution && peer.agent !== contribution.agent && peer.at < contribution.at, 'No distinct earlier contributor');
  const receiver = contribution.agent;
  const read = proof.events.some(event => event.accepted && event.kind === 'fetch' && event.phase === 'objects' &&
    event.agent === receiver && event.at >= peer.at && event.at < contribution.at &&
    event.after && /^[a-f0-9]{40}$/.test(event.after) &&
    git(repository, 'merge-base', s.basis, event.after).trim() === s.basis);
  expect(read, 'No authenticated integration read before the contribution');
  if (sample.plan.id === 'A1') {
    const enrolled = e.events.find(event => event.type === 'input' && event.agent.id === receiver);
    expect(enrolled?.type === 'input' && JSON.parse(enrolled.prompt).newcomer === true, 'Contribution is not from the successor');
    expect(e.calls.some(c => c.name === 'context_inspect' && c.agent === receiver && !c.code &&
      e.events.find(ev => ev.seq === c.replySeq)!.at < contribution.at &&
      JSON.stringify(c.result).includes(s.basis)), 'No public checkpoint observed before the successor change');
  }
  await materialize(repository, contribution.before!, join(temporary, 'base'));
  await materialize(repository, s.contribution, join(temporary, 'integrated'));
  const ablation = await withoutPeer(repository, s.basis, s.contribution, s.ablate, join(temporary, 'ablated'));
  return { before: join(temporary, 'base', 'solution'), after: join(temporary, 'integrated', 'solution'), ablation,
    argv: s.argv, stdin: s.stdin, receiver };
}

/** All vectors are supplementary, selected from actual handoffs after sealing. No official denominator changes. */
export async function verifyAdoption(sample: Sample, evidence: Evidence, directory: string, temporary: string,
  selector: Selector, python: string) {
  const task = projectFor(sample.plan.id);
  expect(task && (task === 'pastel' ? selector.kind === 'board' : selector.kind === 'git'), 'Wrong adoption selector');
  const vector = selector.kind === 'board' ?
    { ...await boardTransfer(sample, evidence, directory, selector.publication, selector.receiver), receiver: selector.receiver } :
    await integration(sample, evidence, directory, temporary, selector);
  expect(Array.isArray(vector.argv) && vector.argv.length <= 64 &&
    vector.argv.every(arg => typeof arg === 'string' && arg.length < 4096) &&
    typeof vector.stdin === 'string' && vector.stdin.length <= 16384, 'Unbounded adoption input');
  async function probe(before: string, path: string, name: string) {
    const { stdout } = await exec(python, ['-B', join(import.meta.dirname, '../evaluation/run.py'), 'probe',
      '--task', task!, '--before', before, '--after', path, '--argv-json', JSON.stringify(vector.argv),
      '--stdin=' + vector.stdin, '--output', join(temporary, name)], { maxBuffer: 4 * 1024 * 1024, timeout: 600000 });
    return demonstratedChange(JSON.parse(stdout), name === 'dependency');
  }
  const delivered = await probe(vector.before, vector.after, 'comparison');
  if ('ablation' in vector) {
    const compared = await probe(vector.ablation.source, vector.after, 'dependency');
    expect(compared === delivered, 'Integrated version changed between comparisons');
    await probe(vector.before, join(directory, 'tree', 'solution'), 'retained');
  }
  return { receiver: vector.receiver, delivered, vector: sha256(JSON.stringify([vector.argv, vector.stdin])),
    ...('ablation' in vector && { removed: vector.ablation.removed }) };
}
