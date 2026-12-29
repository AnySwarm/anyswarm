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
