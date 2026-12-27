// Explicit one-activation opt-in. No private model text or tool transcript is printed.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHost } from '../../src/run/index.js';
import { openRecord } from '../../src/analysis/index.js';
import { directoryProvider, codexExecutor } from '../../src/process/index.js';
import { board, limits, producer, req } from './fixture.js';

if (process.env.ANYSWARM_M2_CODEX !== '1') throw Error('Set ANYSWARM_M2_CODEX=1 to approve a real model call.');
const root = mkdtempSync(join(tmpdir(), 'anyswarm-codex-'));
const writes: string[] = [];
const provider = directoryProvider({ root });
const executor = codexExecutor({ root, binary: process.env.CODEX_BIN, medium: 'board', topic: 'out' });
const host = createHost({ profiles: { worker: { provider, executor } }, managed: { board: board('SWARM_OK', writes) } });
const start = performance.now();
const handle = await host.start(producer, 'Do not use any tools. Return exactly {"value":"SWARM_OK"}.',
  { ...limits, maxActivations: 1, turnMs: 90_000, deadlineMs: 100_000 }, req('run'));
const report = await handle.result();
const verdict = openRecord(await handle.exportRecord()).verify().verdict;
console.log(JSON.stringify({
  elapsedMs: Math.round(performance.now() - start), writes: writes.length, outcome: report.outcome,
  execution: report.execution, resources: report.resources, verdict,
}));
if (report.resources === 'released') rmSync(root, { recursive: true, force: true });
assert.equal(report.outcome, 'completed');
assert.equal(report.execution, 'stopped');
assert.equal(report.resources, 'released');
assert.equal(writes.length, 1);
assert.equal(verdict, 'consistent');
