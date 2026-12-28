import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Fact } from '@anyswarm/core/build';
import { sourceDigest } from '../../../benchmarks/expressiveness/checkpoint.js';
import { gitSeed } from '../../../benchmarks/expressiveness/git/team.js';
import type { GitProof } from '../../../benchmarks/expressiveness/git/proof.js';
import type { GitEvent } from '../../../benchmarks/expressiveness/git/server.js';
import type { Evidence, Event } from '../../../benchmarks/expressiveness/checks/types.js';
import { verifyGit } from '../../../benchmarks/expressiveness/checks/git.js';

const hash = (n: number) => (n + 1).toString(16).padStart(40, '0');
const actors = ['first', 'second', 'third'];
const agent = (id: string) => ({ kind: 'agent', id, run: 'git-proof', generation: 1 } as const);
function fact(kind: string, actor: string, at: number): Fact {
  return { id: kind + actor, cursor: String(at) as Fact['cursor'], runId: 'git-proof', source: 'host', epoch: 1, seq: at, kind,
    at: new Date(at).toISOString(), subject: agent(actor), actorId: actor, causes: [], data: null };
}
async function compilerFixture() {
  const root = await mkdtemp(join(tmpdir(), 'git-evidence-'));
  const seed = gitSeed('G0').seed;
  for (const [path, content] of Object.entries(seed)) await writeFile(join(root, path), content);
  const events: GitEvent[] = actors.map((actor, i) => ({ kind: 'fetch', agent: actor, accepted: true, at: 10 + i, before: hash(0), after: hash(0), phase: 'objects' }));
  let head = hash(0), ordinal = 0;
  for (const [i, task] of ['parser', 'lexer', 'codegen'].entries()) {
    const claimed = hash(++ordinal);
    events.push({ kind: 'push', agent: actors[i], accepted: true, at: 100 + i * 200, before: head, after: claimed, remoteHead: claimed, paths: ['current_tasks/' + task], acquired: [task], released: [] });
    const published = hash(++ordinal);
    events.push({ kind: 'push', agent: actors[i], accepted: true, at: 200 + i * 200, before: claimed, after: published, remoteHead: published, paths: [task + '.mjs', 'current_tasks/' + task], acquired: [], released: [task] });
    head = published;
    await writeFile(join(root, task + '.mjs'), 'export const ' + task + ' = true;\n');
  }
  events.push(...actors.map(actor => ({ kind: 'fetch' as const, agent: actor, accepted: true, at: 800, before: head, after: head, phase: 'objects' })));
  const proof: GitProof = { initial: hash(0), final: head, sealedAt: 1000, digest: await sourceDigest(root), clones: actors.map((actor, i) => ({ agent: actor, head: hash(0), at: 20 + i })), events };
  const native: Event[] = [];
  let seq = 0;
  for (const id of actors) {
    const base = { agent: agent(id), activation: { kind: 'activation' as const, id: id + '-turn', run: 'git-proof', generation: 1 }, role: 'peer' };
    native.push({ ...base, type: 'input', prompt: 'compile', tools: [], seq: ++seq, at: 50 });
    native.push({ ...base, type: 'session', backend: 'codex', sessionId: 'session-' + id, resumed: false, seq: ++seq, at: 51 });
    native.push({ ...base, type: 'final', text: 'done', seq: ++seq, at: 900 });
  }
  native.sort((a,b)=>a.at-b.at).forEach((event,i)=>{event.seq=i+1});
  const evidence: Evidence = { events: native, calls: [], facts: actors.flatMap(id => [fact('agent.ready', id, 30), fact('activation.dispatched', id, 49), fact('activation.settled', id, 901), fact('agent.stopped', id, 950), fact('resource.released', id, 951)]), files: [], report: { runId: 'git-proof', outcome: 'cancelled', result: null, execution: 'stopped', resources: 'released', artifacts: 'na', evidence: 'complete', unresolved: [], usage: null } };
  return { root, proof, evidence };
}

test('offline Git checks prove owners, checkout bytes and peer reads without executing the candidate', async t => {
  const f = await compilerFixture(); t.after(() => rm(f.root, { recursive: true, force: true }));
  assert.deepEqual(await verifyGit('G0', f.proof, f.evidence, f.root), { contention: false, contributors: 3 });
  const owner = structuredClone(f.proof); owner.events.find(e => e.released?.includes('lexer'))!.agent = actors[0];
  await assert.rejects(verifyGit('G0', owner, f.evidence, f.root));
  const late = structuredClone(f.proof); late.events.find(e => e.acquired?.includes('lexer'))!.at = 1001;
  await assert.rejects(verifyGit('G0', late, f.evidence, f.root));
  const broken = structuredClone(f.proof); broken.events.find(e => e.released?.includes('lexer'))!.before = hash(99);
  await assert.rejects(verifyGit('G0', broken, f.evidence, f.root));
  await writeFile(join(f.root, 'lexer.mjs'), 'changed');
  await assert.rejects(verifyGit('G0', f.proof, f.evidence, f.root));
});

test('a self-reported rejection cannot prove contention without an actual refusal or native exit evidence', async t => {
  const f = await compilerFixture(); t.after(() => rm(f.root, { recursive: true, force: true }));
  f.proof.events.push({ kind: 'attempt', agent: actors[1], accepted: false, at: 105, task: 'parser', phase: 'try', before: hash(0), after: hash(50) });
  f.proof.events.push({ kind: 'attempt', agent: actors[1], accepted: false, at: 110, task: 'parser', phase: 'rejected', before: hash(0), after: hash(50) });
  f.proof.events.push({ kind: 'fetch', agent: actors[1], accepted: true, at: 111, phase: 'objects', before: hash(1), after: hash(1) });
  f.proof.events.sort((a, b) => a.at - b.at);
  assert.equal((await verifyGit('G0', f.proof, f.evidence, f.root)).contention, false);
  const first = f.evidence.events.find(e => e.agent.id === actors[1])!;
  f.evidence.events = [...f.evidence.events, { agent: first.agent, activation: first.activation, role: 'peer', seq: 100, at: 112,
    type: 'event', name: 'native.effect', data: { command: 'python3 job.py claim parser', exitCode: 1, status: 'completed', digest: 'a'.repeat(64), id: 'tool-call' } }];
  (f.evidence.events as Event[]).sort((a,b)=>a.at-b.at).forEach((event,i)=>{event.seq=i+1});
  assert.equal((await verifyGit('G0', f.proof, f.evidence, f.root)).contention, true);
  const noEffect = { ...f.evidence, events: f.evidence.events.filter(e => e.type !== 'event') };
  f.proof.events.push({ kind: 'push', agent: actors[1], accepted: false, at: 110, before: hash(0), after: hash(50), reason: 'STALE_HEAD' });
  f.proof.events.sort((a, b) => a.at - b.at);
  assert.equal((await verifyGit('G0', f.proof, noEffect, f.root)).contention, true);
});

test('Git lock recovery requires stopped authority, revoked retry and survivor delivery', async t => {
  const root = await mkdtemp(join(tmpdir(), 'git-recovery-proof-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(gitSeed('FG').seed)) {
    await mkdir(join(root, path, '..'), { recursive: true }); await writeFile(join(root, path), text);
  }
  await mkdir(join(root, 'solution')); await writeFile(join(root, 'solution/answer.txt'), '173\n');
  const events: GitEvent[] = ['failed', 'survivor'].map(agent => ({ kind: 'fetch', agent, at: 10, accepted: true, phase: 'objects', before: hash(0), after: hash(0) }));
  events.push(
    { kind: 'push', agent: 'failed', at: 100, accepted: true, before: hash(0), after: hash(1), remoteHead: hash(1), paths: ['current_tasks/recover'], acquired: ['recover'], released: [] },
    { kind:'defer', agent:'failed', at:101, accepted:false, phase:'captured', preparedAt:101,
      digest:'a'.repeat(64), before:hash(0), after:hash(1) },
    { kind:'denied', agent:'failed', at:351, accepted:false, reason:'AUTH', preparedAt:101,
      digest:'a'.repeat(64), before:hash(0), after:hash(1), remoteHead: hash(2) },
    { kind: 'recover', agent: 'failed', at: 300, accepted: true, before: hash(1), after: hash(2), remoteHead: hash(2), paths: ['current_tasks/recover'], acquired: [], released: ['recover'] },
    { kind: 'push', agent: 'survivor', at: 400, accepted: true, before: hash(2), after: hash(3), remoteHead: hash(3), paths: ['current_tasks/recover'], acquired: ['recover'], released: [] },
    { kind: 'push', agent: 'survivor', at: 500, accepted: true, before: hash(3), after: hash(4), remoteHead: hash(4), paths: ['current_tasks/recover', 'solution/answer.txt'], acquired: [], released: ['recover'] },
  );
  const proof: GitProof = { initial: hash(0), final: hash(4), events, sealedAt: 600, clones: ['failed', 'survivor'].map(agent => ({ agent, head: hash(0), at: 20 })), digest: await sourceDigest(root), late: { actor: 'failed', at: 350, http: 401, packetDigest: 'a'.repeat(64), before:hash(2), after:hash(2) } };
  const evidence: Evidence = { events: ['failed', 'survivor'].map((actor, i) => ({ type: 'input', agent: agent(actor), activation: { kind: 'activation', run: 'git-proof', id: actor + '-turn', generation: 1 }, prompt: '{}', tools: [], role: 'peer', at: 30, seq: i + 1 })), calls: [], files: [], facts: [fact('agent.ready', 'failed', 1), fact('agent.ready', 'survivor', 2), fact('agent.stopped', 'failed', 200)], report: {
    runId: 'git-proof', outcome: 'completed', result: null, execution: 'stopped', resources: 'released',
    artifacts: 'na', evidence: 'complete', unresolved: [], usage: null,
  } };
  assert.deepEqual(await verifyGit('FG', proof, evidence, root), { contention: false, contributors: 1 });
  const running = structuredClone(evidence); running.facts = running.facts.filter(f => f.kind !== 'agent.stopped');
  await assert.rejects(verifyGit('FG', proof, running, root), /positive writer stop/);
  const stillAuthorized = structuredClone(proof); stillAuthorized.late!.http = 200;
  await assert.rejects(verifyGit('FG', stillAuthorized, evidence, root), /Old Git credentials/);
  const replaced = structuredClone(proof);
  replaced.events.find(event => event.kind === 'denied')!.digest = 'b'.repeat(64);
  await assert.rejects(verifyGit('FG', replaced, evidence, root), /earlier Git request/);
  const noRecovery = structuredClone(proof); noRecovery.events = noRecovery.events.filter(e => e.kind !== 'recover');
  await assert.rejects(verifyGit('FG', noRecovery, evidence, root), /missing predecessor/);
});
