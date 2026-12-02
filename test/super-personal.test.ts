import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openInbox, type Inbound } from '../examples/super/inbox.js';

const request: Inbound = { id: 'github:24', thread: 12, kind: 'issue', author: 'owner', text: 'Update the deployment guide' };

test('a replay keeps its receipt and an edited event records a conflict across restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'anys-super-'));
  try {
    const inbox = openInbox(dir);
    const accepted = inbox.accept(request);
    assert.equal(accepted.state, 'queued');
    assert.deepEqual(inbox.accept(request), { ...accepted, duplicate: true });
    inbox.close();
    const reopened = openInbox(dir);
    try {
      assert.equal(reopened.accept({ ...request, text: 'Different instruction' }).state, 'conflict');
      assert.equal(reopened.status().jobs[0]?.id, accepted.job);
      assert.equal(reopened.status().conflicts[0]?.id, request.id);
      assert.equal(reopened.claim()?.input.text, request.text);
      assert.equal(reopened.claim(), undefined);
    } finally { reopened.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('the Router decides who edits and reviews, and follow-up starts from the previous artifact', async () => {
  const { coordinate } = await import('../examples/super/coordinator.js');
  const dir = await mkdtemp(join(tmpdir(), 'anys-super-'));
  const inbox = openInbox(dir);
  const ready = Promise.withResolvers<void>();
  const nextReady = Promise.withResolvers<void>();
  const scopedInputs: unknown[] = [];
  let round = 0;
  const roles: string[] = [];
  const coordinator = coordinate(inbox, {
    async open() {
      const sequence = ++round;
      let turn = 0;
      return {
        async route(input) {
          scopedInputs.push(input);
          const plan = [
            { action: 'delegate', role: 'worker', text: 'Edit the guide' },
            { action: 'delegate', role: 'reviewer', text: 'Verify the new instructions' },
            { action: 'reply', text: 'Reviewed the change' },
          ];
          return JSON.stringify(plan[turn++]);
        },
        async start(role, _text, files) {
          roles.push(role);
          return {
            id: role, steer: async () => 'settled', stop: async () => 'stopped',
            result: Promise.resolve(role === 'reviewer' ? { summary: files['README.md']! }
              : { summary: 'Edited', files: { 'README.md': files['README.md']! + (sequence === 1 ? 'Install\n' : 'Linux\n') } }),
          };
        },
        async close() {},
      };
    },
  }, {
    async baseline() { return { base: 'original', files: { 'README.md': '# Guide\n' } }; },
    async export(entry, baseline, files) {
      return { base: baseline.base, files, patch: entry.input.id + '.patch', sha256: 'fixture', checks: ['checked'] };
    },
  }, true, () => { if (round === 1) ready.resolve(); else nextReady.resolve(); });
  try {
    const first = inbox.accept({ ...request, text: request.text + ' ' + 'x'.repeat(1800) + ' Keep the original heading.' });
    coordinator.dispatch();
    await ready.promise;
    const [original] = inbox.pending();
    assert.equal(original!.delivery?.artifact?.files['README.md'], '# Guide\nInstall\n');
    inbox.setDelivery(original!, { ...original!.delivery!, pull: 50, reply: 'confirmed' }, 'delivered');
    const follow = inbox.accept({ ...request, thread: 50, kind: 'pull', id: 'github:25', text: 'Add the Linux example' });
    assert.equal(follow.job, first.job);
    coordinator.dispatch();
    await nextReady.promise;
    assert.equal(inbox.pending()[0]?.delivery?.artifact?.files['README.md'], '# Guide\nInstall\nLinux\n');
    assert.deepEqual(roles, ['worker', 'reviewer', 'worker', 'reviewer']);
    assert.match(JSON.stringify(scopedInputs[3]), /Add the Linux example/);
    assert.match(JSON.stringify(scopedInputs[3]), /Update the deployment guide/);
    assert.match(JSON.stringify(scopedInputs[3]), /Reviewed the change/);
    assert.match(JSON.stringify(scopedInputs[3]), /Keep the original heading/);
  } finally {
    await coordinator.close();
    inbox.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('two work slots fill while the third independent Issue stays queued', async () => {
  const { coordinate } = await import('../examples/super/coordinator.js');
  const dir = await mkdtemp(join(tmpdir(), 'anys-super-'));
  const inbox = openInbox(dir);
  const release = Promise.withResolvers<void>();
  const coordinator = coordinate(inbox, {
    async open(_entry, signal) {
      return {
        async route() { await release.promise; signal.throwIfAborted(); return '{"action":"reply","text":"Done"}'; },
        async start() { throw new Error('Unexpected delegation'); },
        async close() {},
      };
    },
  }, {
    async baseline() { throw new Error('Unexpected baseline'); },
    async export() { throw new Error('Unexpected export'); },
  }, false, () => {});
  try {
    for (let i = 1; i <= 3; i++) inbox.accept({ ...request, id: 'github:' + i, thread: i });
    coordinator.dispatch();
    assert.deepEqual(inbox.status().events.map(event => event.state).sort(), ['queued', 'working', 'working']);
    const work = inbox.status().events.find(event => event.thread === 1)!.job;
    assert.equal(coordinator.stopWork(work), 1);
    assert.equal(inbox.status().events.find(event => event.thread === 1)?.state, 'stopped');
    assert.equal(inbox.status().events.find(event => event.thread === 2)?.state, 'working');
    assert.deepEqual(inbox.status(1, work).events.map(event => event.state), ['stopped']);
    assert.deepEqual(inbox.status(1, 1).jobs.map(job => job.id), [work]);
    assert.deepEqual(inbox.status(1, 999).jobs, []);
  } finally {
    release.resolve();
    await coordinator.close();
    inbox.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a lost reply receipt is reconciled after restart without another GitHub write', async () => {
  const { outbox } = await import('../examples/super/outbox.js');
  const dir = await mkdtemp(join(tmpdir(), 'anys-super-'));
  let inbox = openInbox(dir);
  let remote: string | undefined;
  const platform = {
    repository: 'owner/repo',
    async findReply() { return remote; },
    async writeReply() {
      if (remote) assert.fail('Replayed an external reply');
      remote = 'https://github.com/owner/repo/issues/12#issuecomment-9';
      throw new Error('lost reply receipt');
    },
    async reconcile() { return undefined; },
    async writeBranch() { throw new Error('Unexpected branch'); },
    async writeCommit() { throw new Error('Unexpected commit'); },
    async writePull() { throw new Error('Unexpected PR'); },
  };
  const signal = AbortSignal.timeout(3000);
  try {
    inbox.accept(request);
    inbox.prepare(inbox.claim()!, { text: 'Work completed', result: 'completed', reply: 'queued' });
    await outbox(inbox, platform, 'owner', false).deliver(inbox.pending()[0]!, signal);
    assert.equal(inbox.status().events[0]?.state, 'unknown');
    inbox.close();
    inbox = openInbox(dir);
    inbox.recover();
    await outbox(inbox, platform, 'owner', false).deliver(inbox.pending()[0]!, signal);
    assert.equal(inbox.status().events[0]?.comment, remote);
    assert.equal(inbox.status().events[0]?.state, 'delivered');
    assert.deepEqual(inbox.pending(), []);
  } finally {
    inbox.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('authorizing a saved patch resumes publication while keeping its prior reply receipt', async () => {
  const { outbox } = await import('../examples/super/outbox.js');
  const dir = await mkdtemp(join(tmpdir(), 'anys-super-'));
  let inbox = openInbox(dir);
  const observed: string[] = [];
  const platform = {
    repository: 'owner/repo',
    async findReply() { return undefined; },
    async writeReply(entry) {
      observed.push(entry.delivery?.replyVersion ?? 'patch');
      return 'https://github.com/owner/repo/issues/12#issuecomment-' + observed.length;
    },
    async reconcile() { return undefined; },
    async writeBranch() { observed.push('branch'); return { object: { sha: 'base' } }; },
    async writeCommit() { observed.push('commit'); return { object: { sha: 'new' } }; },
    async writePull() { return { number: 50, html_url: 'https://github.com/owner/repo/pull/50', body: '' }; },
  } satisfies Parameters<typeof outbox>[1];
  const signal = AbortSignal.timeout(3000);
  try {
    inbox.accept(request);
    inbox.prepare(inbox.claim()!, {
      text: 'Ready for review', result: 'completed', reply: 'queued', publish: 'approval',
      artifact: { base: 'base', files: { 'README.md': 'updated' }, patch: 'existing.patch', sha256: 'digest', checks: ['verified'] },
    });
    await outbox(inbox, platform, 'owner', false).deliver(inbox.pending()[0]!, signal);
    assert.equal(inbox.status().events[0]?.publish, 'approval');
    const original = inbox.status().events[0]?.comment;
    inbox.close();
    inbox = openInbox(dir);
    inbox.resumeApproved();
    await outbox(inbox, platform, 'owner', true).deliver(inbox.pending()[0]!, signal);
    assert.deepEqual(observed, ['patch', 'branch', 'commit', 'publication']);
    assert.equal(inbox.status().jobs[0]?.pull, 50);
    assert.equal(inbox.status().events[0]?.originalComment, original);
    assert.equal(inbox.status().events[0]?.reply, 'confirmed');
  } finally {
    inbox.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the owner can approve a single patch and reject another while automatic publication is disabled', async () => {
  const { outbox } = await import('../examples/super/outbox.js');
  const dir = await mkdtemp(join(tmpdir(), 'anys-super-'));
  let inbox = openInbox(dir);
  const pushed: string[] = [];
  const platform = {
    repository: 'owner/repo',
    async findReply() { return undefined; },
    async writeReply(entry) { return `https://github.com/owner/repo/issues/${entry.job.thread}#issuecomment-${entry.delivery?.replyVersion ? 2 : 1}`; },
    async reconcile() { return undefined; },
    async writeBranch(branch) { pushed.push(branch); return { object: { sha: 'base' } }; },
    async writeCommit() { return { object: { sha: 'commit' } }; },
    async writePull() { return { number: 50, html_url: 'https://github.com/owner/repo/pull/50', body: '' }; },
  } satisfies Parameters<typeof outbox>[1];
  const signal = AbortSignal.timeout(3000);
  try {
    const create = (thread: number) => {
      inbox.accept({ ...request, id: 'issue:' + thread, thread });
      inbox.prepare(inbox.claim()!, { text: 'Updated the guide', result: 'completed', reply: 'queued', publish: 'approval',
        artifact: { base: 'base', files: { 'README.md': 'updated' }, patch: 'guide.patch', sha256: 'digest', checks: ['verified'] } });
    };
    create(12);
    const pendingDelivery = outbox(inbox, platform, 'owner', false);
    await pendingDelivery.deliver(inbox.pending()[0]!, signal);
    create(13);
    await pendingDelivery.deliver(inbox.pending()[0]!, signal);
    const approved = inbox.resolveWork('#12')!;
    const rejected = inbox.resolveWork(inbox.resolveWork('#13')!.id.slice(0, 6))!;
    assert.equal(inbox.decidePublication(approved.id, true)?.publish, 'queued');
    assert.equal(inbox.decidePublication(rejected.id, false, 'Needs changes')?.publish, 'rejected');
    inbox.close();
    inbox = openInbox(dir);
    inbox.resumeApproved();
    for (const entry of inbox.pending()) await outbox(inbox, platform, 'owner', false).deliver(entry, signal);
    assert.deepEqual(pushed, ['anyswarm/personal-' + approved.id]);
    assert.equal(inbox.status(1, approved.id).events[0]?.publish, 'confirmed');
    assert.equal(inbox.status(1, rejected.id).events[0]?.publish, 'rejected');
    assert.equal(inbox.work(rejected.id)?.last, undefined);
  } finally {
    inbox.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Personal ownership excludes another process and is released by the OS after process death', {
  skip: process.platform !== 'darwin' && process.platform !== 'linux', timeout: 10_000,
}, async () => {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const { lockPersonalState } = await import('../examples/super/location.js');
  const dir = await mkdtemp(join(tmpdir(), 'anys-super-lock-'));
  const location = new URL('../examples/super/location.js', import.meta.url).href;
  const child = spawn(process.execPath, ['--expose-gc', '--input-type=module', '-e', `
    const {lockPersonalState} = await import(process.argv[1]);
    process.once('exit', lockPersonalState(process.argv[2]));
    global.gc();
    process.stdout.write('locked');
    setInterval(()=>{}, 1000);
  `, location, dir], { env: { ...process.env, PATH: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = once(child, 'exit');
  try {
    assert.equal(String(await Promise.race([once(child.stdout!, 'data').then(([data]) => data), exited])), 'locked');
    assert.throws(() => lockPersonalState(dir), /Another Personal process/);
    child.kill('SIGKILL');
    await exited;
    const release = lockPersonalState(dir);
    try { assert.throws(() => lockPersonalState(dir), /Another Personal process/); }
    finally { release(); }
    lockPersonalState(dir)();
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
