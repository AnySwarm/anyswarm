import assert from 'node:assert/strict';
import { test } from 'node:test';
import { campaign } from '../../../benchmarks/expressiveness/campaign.js';
import { disposableSeed } from '../../../benchmarks/expressiveness/provision.js';
import { localWorktree } from '@anyswarm/core/sessions';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('one-factor changes cover four native clients and three environments inside 22 approved windows', () => {
  assert.equal(Object.keys(campaign).length, 22);
  const trials = Object.values(campaign);
  assert.equal(trials.reduce((sum, trial) => sum + trial.minutes, 0), 330);
  assert.equal(trials.filter(t => t.minutes === 60).length, 3);
  assert.equal(new Set(trials.map(t => t.backend)).size, 4);
  assert.equal(new Set(trials.map(t => t.environment)).size, 3);
  assert.ok(trials.every(t => t.backend === 'codex' || t.environment === 'docker'));
});

test('the worktree trial detects changes to user files outside disposable member directories', async t => {
  const root = await mkdtemp(join(tmpdir(), 'session-worktree-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const seed = await disposableSeed(join(root, 'source'));
  const env = localWorktree({ root: join(root, '.leases'), repository: seed.path, projectsRoot: join(seed.path, '.worktree') });
  const a = { kind: 'agent', run: 'example', id: 'one', generation: 1 } as const;
  const lease = await env.provider.allocate(a, { requestId: 'lease' }, AbortSignal.timeout(10000));
  assert.equal((await env.execute(lease, { command: '/bin/sh', args: ['-c', 'echo mine > owned.txt'] },
    { signal: AbortSignal.timeout(5000), input: '', async onLine() { return undefined; } })), 'settled');
  assert.equal(await env.provider.release(lease, { requestId: 'release' }), 'released');
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: seed.path, encoding: 'utf8' }).trim(), seed.revision);
  assert.equal(await seed.unchanged(), true);
  await writeFile(join(seed.path, 'untracked.txt'), 'corrupted');
  assert.equal(await seed.unchanged(), false);
});
