import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dockerEnvironment, prepareWorkspace } from '@anyswarm/core/sessions';

const image = process.env.ENVIRONMENT_PROBE_IMAGE!;
assert.ok(image, 'Set ENVIRONMENT_PROBE_IMAGE');
const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8', timeout: 10000 }).trim();
const command = `
const fs=require('fs'), mode=process.argv[1];
if (mode!=='silent') console.log('started');
setTimeout(()=>{fs.writeFileSync(mode,'done');},310000);
`;

test('real Docker long commands respect caller deadlines during silence', { timeout: 400000 }, async t => {
  const base = mkdtempSync(join(tmpdir(), 'long-docker-'));
  const root = join(base, 'registry'),
    managedRoot = join(base, 'store');
  const project = await prepareWorkspace({ kind: 'managed', root: managedRoot });
  const env = dockerEnvironment({ root, managedRoot, image });
  const modes = ['silent', 'initial', 'cancel', 'deadline'];
  const tests = modes.map(async mode => {
    const actor = { kind: 'agent' as const, id: mode, run: 'long', generation: 1 };
    const request = { requestId: randomUUID() };
    try {
      const lease = await env.provider.allocateInWorkspace!(
        actor,
        request,
        AbortSignal.timeout(40000),
        project,
      );
      const lines: string[] = [];
      const cancel = new AbortController();
      const signal = AbortSignal.any([
        cancel.signal,
        AbortSignal.timeout(mode === 'deadline' ? 3000 : 340000),
      ]);
      const start = performance.now();
      const status = await env.execute(
        lease,
        { command: '/usr/bin/node', args: ['-e', command, mode] },
        {
          input: '',
          signal,
          async onLine(line) {
            lines.push(line);
            if (mode === 'cancel') cancel.abort();
            return undefined;
          },
        },
      );
      const elapsedMs = Math.round(performance.now() - start);
      t.diagnostic(JSON.stringify({ mode, status, elapsedMs, aborted: signal.aborted, lines }));
      assert.deepEqual(lines, mode === 'silent' ? [] : ['started']);
      if (mode === 'cancel' || mode === 'deadline') {
        assert.ok(signal.aborted && elapsedMs < 15000);
        assert.equal(status, 'failed');
        assert.equal(existsSync(join(project.directory, mode)), false);
        assert.equal(await env.stop(lease), 'stopped');
      } else {
        assert.equal(status, 'settled');
        assert.ok(elapsedMs >= 310000 && !signal.aborted);
        assert.equal(readFileSync(join(project.directory, mode), 'utf8'), 'done');
      }
    } finally {
      const found = await env.provider.find(actor, request);
      assert.ok(found !== 'unknown' && found.length <= 1);
      for (const lease of found)
        assert.equal(await env.provider.release(lease, { requestId: randomUUID() }), 'released');
    }
  });
  const results = await Promise.allSettled(tests);
  const rows = JSON.parse(readFileSync(join(root, 'environment.json'), 'utf8')).rows;
  for (const row of rows) {
    assert.equal(row.state, 'released');
    assert.equal(docker('ps', '-aq', '--filter', 'label=anyswarm.environment=' + row.identity), '');
  }
  rmSync(base, { recursive: true, force: true });
  for (const result of results) if (result.status === 'rejected') throw result.reason;
});
