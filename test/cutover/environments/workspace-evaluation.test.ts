import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { script, goal } from '../../../scripts/workspace-regression.js';
import { freeSwarm } from '../../../examples/swarm-program/workspace/index.js';
import { startSwarm } from '@anyswarm/core';
import { localWorktree, prepareWorkspace, sessionProfile } from '@anyswarm/core/sessions';

test(
  'T12 readers never observe a partial author even with a delayed marker write',
  { timeout: 20000 },
  async t => {
    const root = mkdtempSync(join(tmpdir(), 't12-race-'));
    const project = await prepareWorkspace({ kind: 'managed', root: join(root, 'projects') });
    const data = project.directory;
    for (const part of ['run', 'contracts']) mkdirSync(join(data, 'src', part), { recursive: true });
    writeFileSync(join(data, 'src/run/swarm.ts'), 's: 1, m:');
    writeFileSync(
      join(data, 'src/contracts/limits.ts'),
      "requested[key] = key === 'deadlineMs' ? 1 : limits[key];",
    );
    const slow = `
 const fs=require('fs'),write=fs.writeFileSync;
 fs.writeFileSync=function(path,value,options){
   if(typeof path==='string' && path.includes('converted')){
     const fd=fs.openSync(path,options?.flag??'w');
     try{Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,250);write(fd,value)}
     finally{fs.closeSync(fd)}
   }else write(path,value,options);
 };
 `;
    const worker = sessionProfile({
      environment: localWorktree({ root: join(root, 'leases') }),
      workspaces: { project },
      settings: {
        backend: 'script',
        baseUrl: 'http://localhost',
        apiKey: 'unused',
        model: 'none',
        effort: 'none',
        workspace: 'writable',
      },
      command: { command: process.execPath, args: ['-e', slow + script] },
    });
    const run = await startSwarm({ profiles: { worker }, timeout: '12s', maxConcurrent: 4 }, freeSwarm(goal));
    const report = await run.result();
    assert.equal(report.resources, 'released');
    t.after(() => rmSync(root, { recursive: true, force: true }));
    assert.equal(report.outcome, 'completed');
    assert.equal(report.inventory?.members.length, 5);
    assert.equal(readFileSync(join(data, 'converted'), 'utf8'), readFileSync(join(data, 'editor'), 'utf8'));
  },
);

import { WorkspaceCohort } from '../../../scripts/workspace-cohort.js';
import { localProvider } from '@anyswarm/core/adapters';

test('T13 rediscovers lost replies, drains past a failed release and retains only unresolved identities', async t => {
  const base = mkdtempSync(join(tmpdir(), 't13-retry-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const file = join(base, 'pending.json');
  const real = localProvider();
  const ids = new Map<string, string>();
  const attempts: string[] = [];
  let fail = true;
  const provider = {
    ...real,
    async allocate(...args: Parameters<typeof real.allocate>) {
      const [agent, request] = args;
      ids.set(agent.id, request.requestId);
      assert.ok(readFileSync(file, 'utf8').includes(request.requestId));
      const lease = await real.allocate(...args);
      if (agent.id === 'member-1') throw Error('lost');
      return lease;
    },
    async find(...args: Parameters<typeof real.find>) {
      assert.equal(ids.get(args[0].id), args[1].requestId);
      return real.find(...args);
    },
    async release(...args: Parameters<typeof real.release>) {
      attempts.push(args[0].resourceKey);
      if (fail && attempts.length === 1) return 'unknown' as const;
      return real.release(...args);
    },
  };
  const group = new WorkspaceCohort(provider, file, 'run', 0, 3);
  await assert.rejects(group.allocate(AbortSignal.timeout(2000)), /lost/);
  await assert.rejects(group.drain(), /unresolved/i);
  assert.equal(new Set(attempts).size, 3);
  const pending = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(pending.length, 1);
  assert.equal(pending[0].agent.id, 'member-0');
  fail = false;
  await group.drain();
  assert.equal(attempts.length, 4);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), []);
});
