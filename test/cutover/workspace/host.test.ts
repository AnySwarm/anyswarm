import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startSwarm, planSwarm } from '@anyswarm/core';
import { localWorktree, prepareWorkspace, sessionProfile } from '@anyswarm/core/sessions';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';

const spec = { profile: 'peer', name: 'a', workspace: 'project' };
async function fixture(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'occupancy-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'store');
  const project = await prepareWorkspace({ kind: 'managed', root });
  const alias = await prepareWorkspace({ kind: 'managed', root, id: project.id });
  const environment = localWorktree({ root: join(base, 'leases') });
  const peer = sessionProfile({
    environment,
    workspaces: { project, alias },
    settings: {
      backend: 'pi',
      apiKey: 'private-key',
      model: 'probe',
      effort: 'low',
      baseUrl: 'http://localhost',
      workspace: 'writable',
    },
  });
  const options = { profiles: { peer }, timeout: '10s' as const, maxCleaning: 1 };
  return { base, root, project, peer, options };
}

test('aliases share a single writer fence through idle time and repeated reconcile', async t => {
  const { options, project, root, base } = await fixture(t);
  const files = () => readdirSync(join(root, project.id));
  const before = files();
  assert.ok(
    (
      await planSwarm(options, async () => {
        throw Error('setup during plan');
      })
    ).ok,
  );
  assert.deepEqual(files(), before);
  const run = await startSwarm(options, async s => {
    await Promise.all([s.spawn(spec), s.spawn({ ...spec, name: 'b', workspace: 'alias' })]);
  });
  await run.ready();
  const attempt = () =>
    startSwarm(options, async s => {
      await s.spawn(spec);
    });
  const rival = await attempt();
  assert.equal((await rival.result()).outcome, 'failed');
  await run.stop();
  const report = await run.result();
  assert.equal(report.inventory?.projects?.length, 1);
  assert.equal(report.inventory?.projects?.[0].state, 'preserved');
  assert.ok(!JSON.stringify(report).includes(base));
  const next = await attempt();
  await next.ready();
  await run.reconcile();
  await run.reconcile();
  assert.equal((await (await attempt()).result()).outcome, 'failed');
  await next.stop();
  assert.deepEqual(files(), before);
});

test('unsupported providers and per-member publishing cannot fall back to private allocation', async t => {
  const { options, peer } = await fixture(t);
  let calls = 0;
  for (const change of [
    {
      provider: localProvider(),
      executor: scriptExecutor(() => {
        calls++;
      }),
    },
    {
      artifacts: {
        async freeze() {
          return 'unknown' as const;
        },
        async publish() {
          return 'unknown' as const;
        },
      },
    },
  ]) {
    const run = await startSwarm({ ...options, profiles: { peer: { ...peer, ...change } } }, async s => {
      await s.spawn({ ...spec, prompt: 'go' });
    });
    const report = await run.result();
    assert.equal(report.outcome, 'failed');
    assert.equal(report.inventory?.members.length, 0);
  }
  assert.equal(calls, 0);
});

test('a different Host process cannot steal a managed writer, even after the owner exits', async t => {
  const { project, root, base, options } = await fixture(t);
  const { execFileSync } = await import('node:child_process');
  const child = `
    import {startSwarm} from '@anyswarm/core';
    import {localWorktree,sessionProfile,prepareWorkspace} from '@anyswarm/core/sessions';
    const [root,id,path]=process.argv.slice(1);
    const project=await prepareWorkspace({kind:'managed',root,id});
    const peer=sessionProfile({environment:localWorktree({root:path}),workspaces:{project},
      settings:{backend:'pi',apiKey:'unused',model:'test',effort:'low',baseUrl:'http://localhost',workspace:'writable'}});
    const run=await startSwarm({profiles:{peer},timeout:'5s'},async s=>{
      await s.spawn({name:'a',profile:'peer',workspace:'project'});
    });
    await run.ready();
    process.exit(0);
  `;
  execFileSync(
    process.execPath,
    ['--input-type=module', '-e', child, root, project.id, join(base, 'child')],
    { timeout: 8000 },
  );
  const attempt = await startSwarm(options, async s => {
    await s.spawn(spec);
  });
  assert.equal((await attempt.result()).outcome, 'failed');
  assert.ok(readdirSync(join(root, project.id, 'writer')).length >= 2);
});

import fs from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

for (const fault of ['lease', 'writer'])
  test('retry EBUSY inside ' + fault + ' deletion and fence stale cleanup', async t => {
    const { options, base, project, root } = await fixture(t);
    const start = () =>
      startSwarm(options, async s => {
        await s.spawn(spec);
      });
    const run = await start();
    await run.ready();
    const leaseRoot = join(base, 'leases');
    const lease = join(
      leaseRoot,
      readdirSync(leaseRoot, { withFileTypes: true }).find(e => e.isDirectory())!.name,
    );
    const writer = join(root, project.id, 'writer');
    const remove = promises.rm,
      rmdir = fs.rmdirSync;
    let hits = 0;
    function fail() {
      if (!hits++) throw Object.assign(Error('busy'), { code: 'EBUSY' });
    }
    try {
      promises.rm = async (path, opts) => {
        if (fault === 'lease' && path === lease) fail();
        return remove(path, opts);
      };
      fs.rmdirSync = path => {
        if (fault === 'writer' && path === writer) fail();
        return rmdir(path);
      };
      syncBuiltinESMExports();
      await run.stop();
    } finally {
      promises.rm = remove;
      fs.rmdirSync = rmdir;
      syncBuiltinESMExports();
    }
    assert.equal(hits, 1);
    assert.equal((await run.result()).resources, 'pending');
    assert.equal((await run.reconcile()).resources, 'released');
    assert.equal((await run.reconcile()).resources, 'released');
    assert.equal(fs.existsSync(lease), false);
    const next = await start();
    try {
      await next.ready();
      const proof = readdirSync(writer);
      await run.reconcile();
      assert.deepEqual(readdirSync(writer), proof);
      assert.equal((await (await start()).result()).outcome, 'failed');
    } finally {
      await next.stop();
    }
    assert.equal(fs.existsSync(writer), false);
  });

test('borrowed selection of managed data shares the cross-Host writer reservation in both orders', async t => {
  const { options, peer, project } = await fixture(t);
  const borrowed = await prepareWorkspace({ kind: 'borrowed', directory: project.directory });
  const start = (binding: typeof project) =>
    startSwarm({ ...options, profiles: { peer: { ...peer, workspaces: { project: binding } } } }, async s => {
      await s.spawn(spec);
    });
  for (const [first, second] of [
    [borrowed, project],
    [project, borrowed],
  ]) {
    const run = await start(first);
    try {
      await run.ready();
      const rival = await start(second);
      try {
        await assert.rejects(rival.ready());
        assert.equal((await rival.result()).outcome, 'failed');
      } finally {
        await rival.stop();
      }
    } finally {
      await run.stop();
    }
  }
});

test('a retry never removes a replacement empty writer directory', async t => {
  const { options, project, root } = await fixture(t);
  const run = await startSwarm(options, async s => {
    await s.spawn(spec);
  });
  await run.ready();
  const writer = join(root, project.id, 'writer');
  const remove = fs.rmdirSync;
  try {
    fs.rmdirSync = path => {
      if (path === writer) throw Object.assign(Error('busy'), { code: 'EBUSY' });
      remove(path);
    };
    syncBuiltinESMExports();
    await run.stop();
  } finally {
    fs.rmdirSync = remove;
    syncBuiltinESMExports();
  }
  fs.renameSync(writer, writer + '-owned');
  fs.mkdirSync(writer, { mode: 0o700 });
  assert.equal((await run.reconcile()).resources, 'pending');
  assert.ok(fs.existsSync(writer));
  remove(writer);
  fs.renameSync(writer + '-owned', writer);
  assert.equal((await run.reconcile()).resources, 'released');
});
