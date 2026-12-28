import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import type { Agent, Controller, Setup } from '@anyswarm/core/build';
import type { PublicContext } from '../../../examples/swarm-program/expressiveness/agensh.js';
import { handoverTrial } from '../../../examples/swarm-program/expressiveness/live/team.js';
import { teamRepository, type GitEvent } from '../../../benchmarks/expressiveness/git/server.js';
import { gitSeed } from '../../../benchmarks/expressiveness/git/team.js';
import { sourceDigest } from '../../../benchmarks/expressiveness/checkpoint.js';
import { verifyGit } from '../../../benchmarks/expressiveness/checks/git.js';
import { collectCalls } from '../../../benchmarks/expressiveness/checks/events.js';
import type { Event } from '../../../benchmarks/expressiveness/checks/types.js';
import type { GitProof } from '../../../benchmarks/expressiveness/git/proof.js';
import { runLiveFixture } from './live-fixture.js';

const execute = promisify(execFile);

test('Git handover verifier uses actual context, source checkpoints, private freshness and survivor overlap', async t => {
  const root = await mkdtemp(join(tmpdir(), 'git-handover-evidence-'));
  const seed = gitSeed('A0');
  const events: GitEvent[] = [];
  const service = await teamRepository({ directory: join(root, 'git'), listen: '127.0.0.1', ...seed, observe: event => events.push(event) });
  t.after(async () => { await service.close(); await rm(root, { recursive: true, force: true }); });
  const clients = new Map<string, { path: string; git(...args: string[]): Promise<string>; job(action: string): Promise<void> }>();
  const clones: GitProof['clones'] = [];
  const trial = handoverTrial();
  const both = Promise.withResolvers<void>(), suggested = Promise.withResolvers<void>(), normalized = Promise.withResolvers<void>(), tokenized = Promise.withResolvers<void>(), complete = Promise.withResolvers<void>();
  let declared = 0;
  const failures: unknown[] = [];
  const wait = async (promise: Promise<void>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('Fixture coordination timed out')), 8000); })]); }
    finally { clearTimeout(timer); }
  };
  let failure: { actor: string; at: number; activation: string; run: string; generation: number } | undefined;
  async function clone(agent: Agent) {
    const path = join(root, 'clone-' + agent.id);
    const password = service.authorize(agent.id);
    const header = 'Authorization: Basic ' + Buffer.from(agent.id + ':' + password).toString('base64');
    await execute('git', ['-c', 'http.extraHeader=' + header, 'clone', '-q', service.url, path]);
    const git = async (...args: string[]) => (await execute('git', ['-C', path, ...args], { encoding: 'utf8' })).stdout.trim();
    await git('config', 'user.name', agent.id); await git('config', 'user.email', 'member@example.invalid'); await git('config', 'http.extraHeader', header);
    clones.push({ agent: agent.id, at: Date.now(), head: await git('rev-parse', 'HEAD') });
    clients.set(agent.id, { path, git, async job(action) { await execute('/usr/bin/python3', ['job.py', action, 'workspace'], { cwd: path, encoding: 'utf8', timeout: 10000 }); } });
  }
  function wrapped<T extends Setup | Controller>(env: T): T {
    return { ...env, async spawn(...args: Parameters<Setup['spawn']>) { const actor = await env.spawn(...args); await clone(actor); return actor; } } as T;
  }
  const setup = trial.program.setup, controller = trial.program.controller!;
  trial.program = { ...trial.program, async setup(env, input) { await setup(wrapped(env), input); }, async controller(env, input) { await controller(wrapped(env), input); } };
  const evidence = await runLiveFixture(trial, { async peer(turn) {
    try {
    const actor = turn.input.self.id, client = clients.get(actor)!;
    const data = JSON.parse(turn.input.prompt) as { newcomer: boolean };
    if (data.newcomer) {
      const instructions = await readFile(join(client.path, 'TEAM.md'), 'utf8');
      assert.match(instructions, /count\(text\) returns the total number of words as a single integer/i);
      assert.deepEqual(await turn.call('context_inbox'), []);
      await wait(tokenized.promise);
      const context = await turn.call('context_inspect') as PublicContext;
      assert.equal(context.retirements.length, 1);
      await client.git('fetch', 'origin'); await client.git('reset', '--hard', 'origin/main');
      await turn.call('context_claim', { task: 'count' });
      await writeFile(join(client.path, 'solution/count.mjs'), "import {normalize} from './normalize.mjs';import {tokenize} from './tokenize.mjs';export const count=text=>tokenize(normalize(text)).length;\n");
      await client.job('post'); const commit = await client.git('rev-parse', 'HEAD');
      await turn.call('context_publish', { commit, summary: 'Count the integrated normalized tokens' });
      complete.resolve(); return;
    }
    await turn.call('context_claim', { task: 'normalize' });
    if (++declared === 2) both.resolve(); await wait(both.promise);
    const state = await turn.call('context_inspect') as PublicContext;
    await mkdir(join(client.path, 'solution'), { recursive: true });
    if (state.claims[0].author === actor) {
      await turn.call('context_send', { to: state.claims[1].author, body: 'Please switch to tokenize' });
      await wait(suggested.promise);
      await turn.call('context_inspect'); await turn.call('context_accept', { id: 'lower' });
      await writeFile(join(client.path, 'solution/normalize.mjs'), 'export const normalize=text=>text.trim().toLowerCase();\n');
      await client.job('post'); const commit = await client.git('rev-parse', 'HEAD');
      await turn.call('context_publish', { commit, summary: 'Normalize by trimming and lowering' });
      normalized.resolve();
      await turn.call('context_retire', { checkpoint: commit, reason: 'Completed public checkpoint' });
      service.revoke(actor); return;
    }
    let inbox: unknown[] = [];
    const inboxDeadline = Date.now() + 4000;
    while (!inbox.length) {
      assert.ok(Date.now() < inboxDeadline, 'Fixture did not receive the negotiation');
      inbox = await turn.call('context_inbox') as unknown[];
      if (!inbox.length) await new Promise(resolve => setTimeout(resolve, 5));
    }
    await turn.call('context_claim', { task: 'tokenize' });
    await turn.call('context_suggest', { id: 'lower', task: 'normalize', body: 'Lowercase before counting' });
    suggested.resolve(); await wait(normalized.promise);
    await writeFile(join(client.path, 'solution/tokenize.mjs'), 'export const tokenize=text=>text.trim()?text.trim().split(/\\s+/):[];\n');
    try { await client.job('post'); assert.fail('The original base must be stale'); }
    catch (error) { assert.equal((error as { code?: number }).code, 1); failure = { actor, at: Date.now(), activation: turn.input.activation.id, run: turn.input.self.run, generation: turn.input.self.generation }; }
    await client.git('fetch', 'origin'); await client.git('rebase', 'origin/main'); await client.job('retry');
    await turn.call('context_publish', { commit: await client.git('rev-parse', 'HEAD'), summary: 'Tokenize whitespace' });
    tokenized.resolve(); await wait(complete.promise);
    } catch (error) {
      failures.push(error);
      for (const signal of [both, suggested, normalized, tokenized, complete]) signal.resolve();
      throw error;
    }
  } });
  assert.deepEqual(failures.map(error => String(error)), []);
  assert.ok(failure);
  evidence.events = [...evidence.events, { type: 'event', name: 'native.effect', data: { command: "/bin/bash -lc 'python3 job.py post workspace'", exitCode: 1, status: 'completed', digest: createHash('sha256').update('actual failed fixture job').digest('hex'), id: 'stale-fixture' },
    agent: { kind: 'agent', id: failure.actor, run: failure.run, generation: failure.generation }, activation: { kind: 'activation', id: failure.activation, run: failure.run, generation: 1 }, role: 'peer', at: failure.at, seq: evidence.events.length + 1 }];
  (evidence.events as Event[]).sort((a,b)=>a.at-b.at || a.seq-b.seq).forEach((event,i)=>{event.seq=i+1;});
  evidence.calls = collectCalls(evidence.events);
  const sealedAt = Date.now(); service.seal();
  const checkout = join(root, 'checkout'); await service.exportTree(checkout);
  const proof: GitProof = { initial: service.initial, clones, events, final: await service.head(), sealedAt, digest: await sourceDigest(checkout) };
  const verified = await verifyGit('A0', proof, evidence, checkout);
  assert.equal(verified.contributors, 3); assert.ok(verified.successor);
  const missingPrivateRead = structuredClone(evidence);
  const failedInbox = missingPrivateRead.calls.find(call => call.name === 'context_inbox' && call.agent === verified.successor)!;
  const result = missingPrivateRead.events.find(event => event.seq === failedInbox.replySeq);
  assert.ok(result?.type === 'result' && result.ok); result.value = [{ from: failure.actor, to: verified.successor, body: 'private copied' }];
  missingPrivateRead.calls = collectCalls(missingPrivateRead.events);
  await assert.rejects(verifyGit('A0', proof, missingPrivateRead, checkout), /empty private inbox/);
  const premature = structuredClone(evidence);
  const successorReady = premature.facts.find(fact => fact.kind === 'agent.ready' && fact.subject?.id === verified.successor)!;
  const survivorId = failure.actor;
  const survivor = premature.facts.find(fact => fact.kind === 'activation.settled' && fact.actorId === survivorId)!;
  survivor.at = new Date(Date.parse(successorReady.at) - 1).toISOString();
  await assert.rejects(verifyGit('A0', proof, premature, checkout), /NOT_OBSERVED.*active/);
});
