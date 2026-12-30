import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localWorktree, type WorkspaceCost } from '@anyswarm/core/sessions';
import { probe } from './probe.js';

for (const fault of ['none', 'separate', 'home'])
  test('live local workspace / ' + fault, { timeout: 180000 }, async t => {
    const base = mkdtempSync(join(tmpdir(), 'exchange-'));
    t.after(() => {
      assert.equal(readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory()).length, 0);
      rmSync(base, { recursive: true, force: true });
    });
    const root = join(base, 'leases');
    const counts = { prepare: 0, seed: 0, checkout: 0, seedBytes: 0, treeWalk: 0 };
    const meter = (event: WorkspaceCost, amount: number) => {
      counts[event] += amount;
    };
    const environment = localWorktree({ root, meter });
    if (fault === 'separate')
      environment.provider.allocateInWorkspace = (a, r, s) => environment.provider.allocate(a, r, s);
    if (fault === 'home') {
      const execute = environment.execute;
      environment.execute = (lease, command, io) =>
        execute(
          lease,
          { ...command, args: ['-e', 'process.env.HOME=process.cwd();' + command.args![1]] },
          io,
        );
    }
    const history: number[] = [];
    const start = performance.now();
    const result = probe(
      {
        environment,
        node: process.execPath,
        meter,
        async inventory(count) {
          const db = new DatabaseSync(join(root, 'leases.sqlite'), { readOnly: true });
          try {
            const rows = db
              .prepare("SELECT * FROM leases WHERE state!='released' OR writer IS NOT NULL")
              .all();
            assert.equal(rows.length, count);
            assert.equal(
              readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory()).length,
              count,
            );
            history.push(count);
          } finally {
            db.close();
          }
        },
      },
      join(base, 'store'),
      fault === 'none' ? 10000 : 800,
    );
    if (fault !== 'none') return assert.rejects(result, /failed/);
    console.log(JSON.stringify({ ...(await result), counts, history, elapsedMs: performance.now() - start }));
    assert.deepEqual(counts, { prepare: 1, seed: 0, checkout: 0, seedBytes: 0, treeWalk: 0 });
  });

import { faults, verifyFault } from './faults.js';
for (const fault of faults)
  test('local fault / ' + fault, { timeout: 180000 }, async t => {
    const base = mkdtempSync(join(tmpdir(), 'fault-'));
    t.after(() => {
      assert.equal(readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory()).length, 0);
      rmSync(base, { recursive: true, force: true });
    });
    const root = join(base, 'private');
    await verifyFault(
      {
        environment: localWorktree({ root }),
        node: process.execPath,
        async inventory(count) {
          assert.equal(readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory()).length, count);
        },
      },
      join(base, 'store'),
      fault,
    );
  });
