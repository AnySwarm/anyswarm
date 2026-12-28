import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHost, openRecord, type Agent, type Activation } from '@anyswarm/core';
import { localProvider, scriptExecutor, type Executor } from '@anyswarm/core/adapters';
import { compilerTrial } from '../examples/swarm-program/expressiveness/reference/compiler/program.js';

const exec = promisify(execFile);
const request = (requestId: string) => ({ requestId });
async function git(directory: string, ...args: string[]) {
  return (await exec('git', ['-C', directory, ...args], { encoding: 'utf8', timeout: 5000 })).stdout.trim();
}
function bounded<T>(pending: Promise<T>, ms = 5000): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    pending,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error('Compiler test did not progress')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

test('new Compiler Program lets beta and gamma publish generation two before held alpha generation one', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'm21-compiler-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const remote = join(directory, 'remote.git');
  await exec('git', ['init', '--bare', '--initial-branch=main', remote]);
  const seed = join(directory, 'seed');
  await exec('git', ['clone', remote, seed]);
  await git(seed, 'config', 'user.name', 'Compiler fixture');
  await git(seed, 'config', 'user.email', 'compiler@example.invalid');
  await writeFile(join(seed, 'README.md'), 'Independent generation checkpoint fixture.\n');
  await git(seed, 'add', 'README.md');
  await git(seed, 'commit', '-m', 'Seed');
  await git(seed, 'push', 'origin', 'main');
  const seats = new Map<string, { name: string; generation: number; directory: string }>();
  const started: string[] = [];
  const alphaRelease = Promise.withResolvers<void>();
  const peersDone = Promise.withResolvers<void>();
  let published = Promise.resolve();
  let fastSecond = 0;
  const executor = scriptExecutor(async (port, signal) => {
    const seat = seats.get(port.self.id)!;
    started.push(seat.name + seat.generation);
    assert.equal((await port.bindings()).length, 0);
    if (seat.name === 'alpha' && seat.generation === 1) {
      await writeFile(join(seat.directory, 'private-alpha'), 'Unpublished private context');
      await bounded(alphaRelease.promise);
    }
    signal.throwIfAborted();
    // The fixture serializes network writes only to avoid accidental push races.
    // The Program must independently schedule both faster replacement seats.
    const prior = published;
    const done = Promise.withResolvers<void>();
    published = done.promise;
    await prior;
    try {
      await git(seat.directory, 'pull', '--rebase', 'origin', 'main');
      if (seat.generation === 2) {
        const predecessor = await readFile(join(seat.directory, seat.name + '-1.txt'), 'utf8');
        assert.equal(predecessor, seat.name + ' public checkpoint');
        await assert.rejects(access(join(seat.directory, 'private-alpha')));
      }
      const file = seat.name + '-' + seat.generation + '.txt';
      await writeFile(join(seat.directory, file), seat.name + ' public checkpoint');
      await git(seat.directory, 'add', file);
      await git(seat.directory, 'commit', '-m', file);
      await git(seat.directory, 'push', 'origin', 'main');
    } finally {
      done.resolve();
    }
    if (seat.name !== 'alpha' && seat.generation === 2 && ++fastSecond === 2) peersDone.resolve();
  });
  const trial = compilerTrial({
    remote,
    onMember(name, generation, member) {
      seats.set(member.id, { name, generation, directory: join(directory, member.id) });
    },
    async prepare(_name, _generation, member) {
      const seat = seats.get(member.id)!;
      await exec('git', ['clone', remote, seat.directory]);
      await git(seat.directory, 'config', 'user.name', 'Fixture ' + member.id);
      await git(seat.directory, 'config', 'user.email', member.id + '@example.invalid');
    },
  });
  assert.deepEqual(trial.managed, {});
  assert.deepEqual(trial.roles.peer.tools, []);
  const h = await createHost({
    window: 1,
    profiles: { peer: { provider: localProvider(), executor } },
  }).start(trial.program, null, { ...trial.limits, turnMs: 15000, deadlineMs: 30000 }, request('compiler'));
  t.after(async () => {
    alphaRelease.resolve();
    await h.stop(request('cleanup'));
  });
  await bounded(peersDone.promise);
  assert.equal(started.includes('alpha2'), false);
  assert.equal(started.includes('beta2'), true);
  assert.equal(started.includes('gamma2'), true);
  alphaRelease.resolve();
  const report = await bounded(h.result());
  assert.equal(report.outcome, 'completed');
  assert.equal(report.resources, 'released');
  assert.deepEqual(report.result, { seats: 3, generations: 2 });
  assert.equal(new Set(seats.keys()).size, 6);
  const independent = join(directory, 'independent');
  await exec('git', ['clone', remote, independent]);
  for (const name of ['alpha', 'beta', 'gamma'])
    for (const gen of [1, 2])
      assert.equal(
        await readFile(join(independent, name + '-' + gen + '.txt'), 'utf8'),
        name + ' public checkpoint',
      );
  await assert.rejects(access(join(independent, 'private-alpha')));
  const record = openRecord(await h.exportRecord());
  assert.equal(record.verify().verdict, 'consistent');
  const facts = [...record.history()];
  assert.equal(facts.filter((f) => f.kind === 'medium.mounted').length, 0);
  assert.equal(facts.filter((f) => f.kind === 'activation.accepted').length, 6);
});

for (const mode of ['failed', 'refused', 'cancelled', 'unconfirmed-stop'] as const)
  test('Compiler never creates generation two after ' + mode, async () => {
    const starts: Agent[] = [];
    const executor = scriptExecutor(() => {
      if (mode === 'failed') throw Error('member failed');
    });
    if (mode === 'refused') executor.dispatch = async () => 'rejected';
    if (mode === 'cancelled') {
      executor.dispatch = async () => 'accepted';
      executor.status = async () => 'busy';
      executor.interrupt = async () => 'stopped';
    }
    if (mode === 'unconfirmed-stop') executor.stop = async () => 'unknown';
    const trial = compilerTrial({
      names: ['only'],
      generations: 2,
      remote: 'unused',
      onMember(_n, _g, a) {
        starts.push(a);
      },
    });
    const h = await createHost({
      cleanupMs: 40,
      profiles: { peer: { provider: localProvider(), executor } },
    }).start(trial.program, null, { ...trial.limits, turnMs: 30, deadlineMs: 1000 }, request(mode));
    const report = await bounded(h.result());
    assert.equal(report.outcome, 'failed');
    assert.equal(starts.length, 1);
    if (mode === 'unconfirmed-stop') {
      assert.equal(report.resources, 'pending');
      assert.ok(report.unresolved.length);
    } else assert.equal(report.resources, 'released');
  });

test('duplicate completion from an old compiler turn cannot complete the new generation', async () => {
  const oldDone = new Map<string, Parameters<Executor['dispatch']>[5]>();
  const turns: Activation[] = [];
  const second = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const executor = scriptExecutor(async () => {
    if (turns.length === 2) {
      second.resolve();
      await release.promise;
    }
  });
  const dispatch = executor.dispatch;
  executor.dispatch = (...args) => {
    turns.push(args[0]);
    oldDone.set(args[0].id, args[5]);
    return dispatch(...args);
  };
  const starts: Agent[] = [];
  const trial = compilerTrial({
    names: ['only'],
    generations: 2,
    remote: 'unused',
    onMember(_n, _g, a) {
      starts.push(a);
    },
  });
  const h = await createHost({
    window: 1,
    profiles: { peer: { provider: localProvider(), executor } },
  }).start(trial.program, null, { ...trial.limits, deadlineMs: 5000, turnMs: 4000 }, request('stale'));
  try {
    await bounded(second.promise);
    oldDone.get(turns[0].id)?.('settled');
    oldDone.get(turns[0].id)?.('failed');
    const snap = await h.snapshot(turns[1]);
    assert.equal((snap.state as { state: string }).state, 'accepted');
    assert.equal(starts.length, 2);
    release.resolve();
    assert.equal((await bounded(h.result())).outcome, 'completed');
    const record = openRecord(await h.exportRecord());
    assert.equal([...record.history()].filter((f) => f.kind === 'activation.settled').length, 2);
    assert.equal(record.verify().verdict, 'consistent');
  } finally {
    release.resolve();
    await h.stop(request('cleanup'));
  }
});

test('Compiler preparation failure holds the whole initial barrier and releases every allocated seat', async () => {
  let dispatched = 0;
  const allocated: string[] = [];
  const trial = compilerTrial({
    names: ['alpha', 'beta', 'gamma'],
    generations: 2,
    remote: 'unused',
    onMember(_name, _generation, member) {
      allocated.push(member.id);
    },
    async prepare(name) {
      if (name === 'beta') throw Error('Private clone cannot be prepared');
    },
  });
  const executor = scriptExecutor(() => {
    dispatched++;
  });
  const h = await createHost({ profiles: { peer: { provider: localProvider(), executor } } }).start(
    trial.program,
    null,
    { ...trial.limits, deadlineMs: 1000, turnMs: 500 },
    request('prepare-failed'),
  );
  const report = await bounded(h.result());
  assert.equal(report.outcome, 'failed');
  assert.equal(report.resources, 'released');
  assert.equal(dispatched, 0);
  assert.equal(allocated.length, 2);
  const record = openRecord(await h.exportRecord());
  assert.equal(record.verify().verdict, 'consistent');
  assert.equal([...record.history()].filter((f) => f.kind === 'resource.released').length, 2);
});
