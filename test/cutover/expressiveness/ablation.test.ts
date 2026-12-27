import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demonstratedChange, withoutPeer } from '../../../benchmarks/expressiveness/checks/ablation.js';

test('a transfer probe may remove only surviving lines from the authenticated peer commit', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'peer-probe-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-c','user.name=fixture','-c','user.email=fixture@example.invalid',
    ...args], { cwd: directory, encoding:'utf8', env:{PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'} }).trim();
  git('init','-q','--object-format=sha1');
  await mkdir(join(directory,'solution'));
  const path = 'solution/filter.js';
  async function commit(text: string) {
    await writeFile(join(directory, path),text);
    git('add','--',path);
    git('commit','-qm','version');
    return git('rev-parse','HEAD');
  }
  const basis = await commit('const fromPeer = 41;\n');
  const version = 'const own = 1;\nconst fromPeer = 41;\nprint(own + fromPeer);\n';
  const recipient = await commit(version);
  const repo = join(directory,'.git');
  const output = join(directory,'temporary');
  const trial = (first: number, last: number) => withoutPeer(repo, basis, recipient, { path, first, last }, output);
  await assert.rejects(trial(1,2), /attributable/);
  await assert.rejects(trial(3,3), /attributable/);
  const removed = await trial(2,2);
  assert.equal(await readFile(join(removed.source,'filter.js'),'utf8'),'const own = 1;\nprint(own + fromPeer);\n');
  assert.equal(await readFile(join(directory,path),'utf8'),version);
});

test('an unrelated improvement still works without the peer and cannot count as adoption', () => {
  const probe = { kind:'adoption-probe', verified:true, resourcesReleased:true, reference:{exit:0},
    before:{build:{built:true},observation:{exit:0},matches:false},
    after:{build:{built:true},observation:{exit:0},matches:true,sourceSha256:'after'} };
  assert.equal(demonstratedChange(probe),'after');
  const changed = { ...probe, before: { ...probe.before, observation: { exit: 0, stdoutBase64: 'YQ==' } },
    after: { ...probe.after, observation: { exit: 0, stdoutBase64: 'Yg==' } } };
  assert.equal(demonstratedChange(changed, true), 'after');
  assert.throws(() => demonstratedChange({ ...changed, before: { ...changed.before, observation: { exit: 1 } } }, true));
  assert.throws(() => demonstratedChange({...probe,before:{...probe.before,matches:true}}));
  assert.throws(() => demonstratedChange({...probe,before:{...probe.before,observation:{exit:-1}}}));
  assert.throws(() => demonstratedChange({...probe,resourcesReleased:false}));
});
