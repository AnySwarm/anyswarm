import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { GitHub, GitHubApiError } from '../examples/super/github.js';
import { openInbox, type Inbound } from '../examples/super/inbox.js';
import { outbox } from '../examples/super/outbox.js';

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

test('feedback during downtime is recovered once after a lost Draft PR creation receipt', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'anys-super-'));
  let inbox = openInbox(dir);
  const repo = 'owner/repo';
  const base = 'a'.repeat(40);
  const commit = 'b'.repeat(40);
  const settings = { repository: repo, account: 'owner', users: ['owner'], paths: ['README.md'], publish: true,
    pollMs: 2000, since: '2026-01-01T00:00:00Z' };
  const signal = AbortSignal.timeout(5000);
  const github = new GitHub(repo, 'fixture-token');
  const comment = (id: number, thread: number, kind: 'pull' | 'issues', seconds: string, login: string, body: string) => ({
    id, issue_url: `https://api.github.com/repos/${repo}/issues/${thread}`,
    html_url: `https://github.com/${repo}/${kind}/${thread}#issuecomment-${id}`,
    body, user: { login, type: 'User' }, created_at: `2026-01-01T00:00:${seconds}Z`, updated_at: `2026-01-01T00:00:${seconds}Z`,
  });
  const feedback = comment(89, 50, 'pull', '10', 'owner', 'Add the Linux example');
  const forbidden = comment(90, 50, 'pull', '11', 'stranger', '/super Change the guide');
  const unrelated = comment(91, 51, 'pull', '20', 'owner', '/super Unlinked PR');
  let pullBody: string | undefined;
  let pullReads = 0;
  const writes: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: URL, init?: RequestInit) => {
    const path = input.pathname.replace('/repos/' + repo, '');
    if (init?.method === 'POST') {
      writes.push(path);
      if (path === '/git/refs') return Response.json({ object: { sha: base } });
      if (path === '/graphql') return Response.json({ data: { createCommitOnBranch: { commit: { oid: commit } } } });
      if (path === '/pulls') {
        assert.equal(pullBody, undefined, 'must not create a second GitHub PR');
        pullBody = JSON.parse(String(init.body)).body;
        throw new Error('connection lost after GitHub created the PR');
      }
      if (path === '/issues/12/comments') return Response.json(comment(102, 12, 'issues', '25', 'owner', 'receipt'));
    }
    if (path === '') return Response.json({ full_name: repo, default_branch: 'main' });
    if (path === '/git/ref/heads/main') return Response.json({ object: { sha: base } });
    if (path.startsWith('/git/ref/heads/anyswarm')) return Response.json({ object: { sha: commit } });
    if (path === '/pulls') return Response.json([{ number: 50, html_url: `https://github.com/${repo}/pull/50`, body: pullBody }]);
    if (path === '/issues/comments') {
      const since = input.searchParams.get('since')!;
      return Response.json([feedback, forbidden, unrelated].filter(row => Date.parse(row.updated_at) >= Date.parse(since)));
    }
    if (path === '/issues/50/comments') {
      return ++pullReads === 1 ? new Response(null, { status: 503 }) : Response.json([feedback, forbidden]);
    }
    if (path === '/issues/12/comments') return Response.json([]);
    assert.fail('Unexpected GitHub request: ' + path);
  });
  try {
    const work = inbox.accept(request).job;
    inbox.prepare(inbox.claim()!, { text: 'Updated', result: 'completed', publish: 'queued', reply: 'queued',
      artifact: { base, files: { 'README.md': 'new' }, patch: 'guide.patch', sha256: 'digest', checks: [] } });
    await outbox(inbox, github, 'owner', true).deliver(inbox.pending()[0]!, signal);
    assert.equal(inbox.status().events[0]?.publish, 'unknown');
    inbox.close();
    inbox = openInbox(dir);
    inbox.recover();
    await github.poll(settings, inbox, signal);
    assert.equal(inbox.topic(50, 'pull'), undefined);
    assert.equal(inbox.get('githubCursor'), unrelated.updated_at);
    await outbox(inbox, github, 'owner', true).deliver(inbox.pending()[0]!, signal);
    assert.equal(inbox.topic(50, 'pull')?.id, work);
    inbox.close();
    inbox = openInbox(dir);
    await assert.rejects(github.poll(settings, inbox, signal), /HTTP 503/);
    await github.poll(settings, inbox, signal);
    await github.poll(settings, inbox, signal);
    const replayed = inbox.claim();
    assert.equal(replayed?.job.id, work);
    assert.equal(replayed?.input.id, 'github:89');
    assert.equal(replayed?.input.text, 'Add the Linux example');
    assert.equal(inbox.status().events.length, 2, 'only the original request and authorized feedback');
    assert.equal(pullReads, 2, 'retry the failed PR read once and then clear it');
    assert.deepEqual(writes, ['/git/refs', '/graphql', '/pulls', '/issues/12/comments']);
  } finally {
    inbox.close();
    await rm(dir, { recursive: true, force: true });
  }
});

for (const lost of ['branch', 'commit'] as const) {
  test(`a lost ${lost} receipt is reconciled without repeating any GitHub write`, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'anys-super-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const ref = { object: { sha: 'fixture-ref' } };
    const actions: string[] = [];
    const write = (step: string) => {
      assert.equal(actions.includes(step), false, `repeated ${step} write`);
      actions.push(step);
      if (step === lost) throw new Error('lost mutation receipt');
      return ref;
    };
    const platform = {
      repository: 'owner/repo',
      async writeBranch() { return write('branch'); }, async writeCommit() { return write('commit'); },
      async writePull() { write('pull'); return { number: 50, html_url: 'https://github.com/owner/repo/pull/50', body: '' }; },
      async findReply() { return undefined; },
      async writeReply() { write('reply'); return 'https://github.com/owner/repo/issues/12#issuecomment-1'; },
      async reconcile(step) { assert.equal(step, lost); actions.push('read:' + step); return ref; },
    } satisfies Parameters<typeof outbox>[1];
    const signal = AbortSignal.timeout(3000);
    let inbox = openInbox(dir);
    try {
      inbox.accept(request);
      inbox.prepare(inbox.claim()!, { text: 'Updated', result: 'completed', publish: 'queued', reply: 'queued',
        artifact: { base: ref.object.sha, files: { 'README.md': 'new' }, patch: 'guide.patch', sha256: 'digest', checks: [] } });
      await outbox(inbox, platform, 'owner', true).deliver(inbox.pending()[0]!, signal);
      assert.equal(inbox.status().events[0]?.publish, 'unknown');
      inbox.close();
      inbox = openInbox(dir);
      await outbox(inbox, platform, 'owner', true).deliver(inbox.pending()[0]!, signal);
      assert.equal(inbox.status().events[0]?.publish, 'confirmed');
      assert.equal(inbox.status().events[0]?.reply, 'confirmed');
      assert.deepEqual(actions.filter(action => !action.startsWith('read:')), ['branch', 'commit', 'pull', 'reply']);
    } finally { inbox.close(); }
  });
}

test('a read-only GitHub credential keeps the patch and clearly reports the missing reply permission', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'anys-super-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const platform = {
    repository: 'owner/repo',
    async findReply() { return undefined; },
    async writeReply() { throw new GitHubApiError(403, 'Issues: write', true); },
    async reconcile() { assert.fail('unexpected reconcile'); },
    async writeBranch() { assert.fail('publication was not approved'); },
    async writeCommit() { assert.fail('publication was not approved'); },
    async writePull() { assert.fail('publication was not approved'); },
  } satisfies Parameters<typeof outbox>[1];
  const inbox = openInbox(dir);
  try {
    inbox.accept(request);
    inbox.prepare(inbox.claim()!, { text: 'Updated', result: 'completed', publish: 'queued', reply: 'queued',
      artifact: { base: 'base', files: { 'README.md': 'new' }, patch: 'guide.patch', sha256: 'digest', checks: [] } });
    await outbox(inbox, platform, 'owner', false).deliver(inbox.pending()[0]!, AbortSignal.timeout(3000));
    const status = inbox.status();
    assert.equal(status.jobs[0]?.artifact?.patch, 'guide.patch');
    assert.equal(status.events[0]?.problem, 'github_reply_permission_required');
    assert.equal(status.events[0]?.reply, 'queued');
    assert.equal(status.events[0]?.publish, 'approval');
    assert.equal(status.jobs[0]?.pull, undefined);
  } finally { inbox.close(); }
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

test('Personal setup reports only verified reads and explains the configured Codex incompatibility', async t => {
  const { personalActions } = await import('../examples/super/actions.js');
  const { default: definition } = await import('../examples/super/project.js');
  const dir = await mkdtemp(join(tmpdir(), 'anys-super-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [key, value] of Object.entries({ ANYSWARM_SUPER_STATE_DIR: dir, ANYSWARM_SUPER_GITHUB_TOKEN: 'fixture-token',
    ANYSWARM_EXECUTOR: 'codex', ANYSWARM_MODEL_URL: 'https://model.example/v1/responses', ANYSWARM_MODEL_ID: 'fixture-model' })) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
  }
  const base = 'a'.repeat(40);
  t.mock.method(globalThis, 'fetch', async (input: URL, init?: RequestInit) => {
    assert.equal(init?.method, 'GET', 'setup must not write to GitHub or call the model');
    const path = input.pathname.replace('/repos/owner/repo', '');
    if (path === '/user') return Response.json({ login: 'owner' });
    if (path === '') return Response.json({ full_name: 'owner/repo', default_branch: 'main', permissions: { push: false } });
    if (path === '/issues/comments') return Response.json([]);
    if (path === '/git/ref/heads/main') return Response.json({ object: { sha: base } });
    if (path === '/git/commits/' + base) return Response.json({ tree: { sha: 'tree' } });
    if (path === '/git/trees/tree') return Response.json({ tree: [{ type: 'blob', path: 'README.md', mode: '100644', sha: 'blob' }] });
    if (path === '/git/blobs/blob') return Response.json({ encoding: 'base64', content: 'Cg==', size: 1 });
    assert.fail('Unexpected setup request: ' + path);
  });
  const result = await personalActions(definition).setup({ cwd: dir, signal: AbortSignal.timeout(5000), args: '--repo owner/repo' });
  assert.equal(typeof result, 'object');
  const report = result as unknown as Record<string, unknown>;
  assert.equal(report.configured, true);
  assert.equal(report.account, 'owner');
  assert.equal(report.repository, 'owner/repo');
  assert.deepEqual(report.github, { repositoryRead: 'verified', commentRead: 'verified', contentRead: 'verified',
    replyWrite: 'unverified', publicationWrite: 'repository-push-denied' });
  assert.match(JSON.stringify(report.backend), /requires Pi/);
  assert.doesNotMatch(JSON.stringify(report.backend), /Set ANYSWARM_MODEL_URL/);
  assert.match(JSON.stringify(report.backend), /unverified/);
});

test('Personal reports the GitHub identity mismatch stage without exposing credential values', async t => {
  const { createHarnessSession } = await import('@anyswarm/core');
  const { default: definition } = await import('../examples/super/project.js');
  const dir = await mkdtemp(join(tmpdir(), 'anys-super-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [key, value] of Object.entries({ ANYSWARM_SUPER_STATE_DIR: dir, ANYSWARM_SUPER_GITHUB_TOKEN: 'private-fixture-token' })) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
  }
  await writeFile(join(dir, 'settings.json'), JSON.stringify({ repository: 'owner/repo', account: 'owner', users: ['owner'],
    paths: ['README.md'], publish: false, pollMs: 2000, since: '2026-01-01T00:00:00Z' }), { mode: 0o600 });
  t.mock.method(globalThis, 'fetch', async (input: URL) => {
    if (input.pathname === '/user') return Response.json({ login: 'other-account' });
    if (input.pathname === '/repos/owner/repo') return Response.json({ full_name: 'owner/repo' });
    if (input.pathname === '/repos/owner/repo/issues/comments') return Response.json([]);
    assert.fail('Unexpected startup request: ' + input.pathname);
  });
  const session = createHarnessSession(definition, { launchDirectory: dir, outputRoot: join(dir, 'reports') });
  await session.start({ cwd: dir, prompt: 'start source' }, { requestId: 'start' });
  const result = await session.completion!;
  assert.equal(result.reason, 'PERSONAL_GITHUB_ACCOUNT_MISMATCH');
  const diagnostic = (result.result as Record<string, unknown>).startupFailure;
  assert.match(JSON.stringify(diagnostic), /github-identity/);
  assert.match(JSON.stringify(diagnostic), /credential for the configured account/);
  assert.doesNotMatch(JSON.stringify(result), /private-fixture-token/);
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
