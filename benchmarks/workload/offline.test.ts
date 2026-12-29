import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, symlinkSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { snapshot, decode, inventory } from './evidence.mjs';
import { summarize, concurrency } from './metrics.mjs';

const temp = () => mkdtempSync(join(tmpdir(), 'workload-test-'));
const cli = resolve('benchmarks/workload/cli.mjs');
const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: {} });
test('C01 no private files or credentials produces seven summaries and no timing estimates', () => {
  const d = temp(),
    manifest = join(d, 'empty.json');
  writeFileSync(manifest, '{"schema":1,"runs":[]}');
  for (const [name, ...args] of [
    ['inventory'],
    ['ingest', '--inventory', join(d, 'inventory'), '--manifest', manifest],
    ['verify', '--dataset', join(d, 'ingest')],
    ['plan', '--dataset', join(d, 'verify'), '--tier', 'offline'],
    ['characterize', '--dataset', join(d, 'verify')],
  ]) {
    const result = run(name, ...args, '--out', join(d, name));
    assert.equal(result.status, 0, result.stderr);
  }
  const a = JSON.parse(readFileSync(join(d, 'characterize', 'summary.json'), 'utf8'));
  assert.equal(a.decision, 'COVERAGE_GAP');
  assert.equal(a.runs.length, 7);
  assert.equal(a.imported, 0);
  assert.equal(a.recommendations.length, 0);
  assert.ok(a.runs.every((r: any) => r.metrics === null));
  assert.notEqual(run('collect', '--tier', 't-only', '--out', join(d, 'live')).status, 0);
  assert.notEqual(
    run('plan', '--dataset', join(d, 'verify'), '--tier', 't-only', '--out', join(d, 'paid')).status,
    0,
  );
  assert.notEqual(run('inventory', '--out', join(d, 'inventory')).status, 0);
});
test('C02/C12 allowlist rejects duplicates, links, traversal and unmatched bytes', () => {
  const root = temp(),
    row = {
      ...inventory().runs[1],
      privateRoot: root,
      fileAllowlist: ['delivery.json'],
      expectedDigests: {},
    };
  assert.throws(() => snapshot({ schema: 1, runs: [row, row] }));
  for (const name of ['../delivery.json', '/etc/passwd', 'profile.json', '.env'])
    assert.throws(() => snapshot({ schema: 1, runs: [{ ...row, fileAllowlist: [name] }] }));
  writeFileSync(join(root, 'file'), '{}');
  symlinkSync('file', join(root, 'delivery.json'));
  assert.throws(() => snapshot({ schema: 1, runs: [row] }));
  const folder = temp();
  writeFileSync(join(folder, 'delivery.json'), '{}');
  const result = snapshot({
    schema: 1,
    runs: [{ ...row, privateRoot: folder, expectedDigests: { 'delivery.json': '0'.repeat(64) } }],
  });
  assert.equal(decode(result[0]).availability, 'mismatch');
});

function sample() {
  const events: any[] = [],
    facts: any[] = [],
    requests: any[] = [];
  for (const g of [1, 2]) {
    const activation = { run: 'r', id: 'act' + g },
      agent = { run: 'r', id: 'user', generation: g };
    for (const [kind, time] of [
      ['dispatched', 0],
      ['settled', 50],
    ] as const)
      facts.push({
        seq: facts.length + 1,
        epoch: 1,
        kind: 'activation.' + kind,
        runId: 'r',
        actorId: agent.id,
        subject: { kind: 'activation', id: activation.id },
        at: new Date(1000 + 100 * g + time).toISOString(),
      });
    for (const f of [
      { type: 'input' },
      { type: 'call', name: 'team_list', id: 'reused' },
      { type: 'result', id: 'reused', ok: true },
    ]) {
      events.push({ ...f, at: 1000 + 100 * g + events.length, seq: events.length, activation, agent });
    }
  }
  for (const attempt of [1, 2, 3])
    requests.push({
      agent: 'user',
      activation: 'act1',
      attempt,
      exchange: 'exchange',
      started: 1000 + attempt,
      ended: 1001 + attempt,
      status: attempt === 3 ? 'completed' : 'rejected',
      forwarded: attempt === 3,
      actions: [{ id: 'a' }, { id: 'a' }],
      usage: attempt === 3 ? { input_tokens: 10, cached_tokens: 9, output_tokens: 1 } : undefined,
    });
  return {
    program: 'T',
    run: { startedAt: 1000, endedAt: 1500 },
    record: { runId: 'r', facts, report: {} },
    native: events,
    requests,
  };
}
test('C04 call IDs are scoped by agent, generation and turn, including zero and unknown usage', () => {
  const r = sample();
  r.requests.push({ ...r.requests[2] });
  const { metrics: m, calls, turns } = summarize(r)!;
  assert.deepEqual(
    calls.map((x: any) => x.agent),
    turns.map((x: any) => x.agent),
  );
  assert.deepEqual(
    m.perAgent.map((x: any) => x.tools),
    [1, 1],
  );
  assert.equal(m.members, 2);
  assert.equal(m.attempts, 3);
  assert.equal(m.exchanges, 1);
  assert.equal(m.actions, 3);
  assert.equal(m.usage.input, 10);
  assert.equal(m.usage.missing, 2);
  assert.equal(m.usage.cached, 9);
  assert.equal(m.strictNoIO, null);
  assert.equal(m.maxList, null);
  assert.equal(m.objects[0].members, 2);
  r.requests[3].ended++;
  assert.throws(() => summarize(r), /conflicting/);
});
test('C05 unfinished and overlapping attempts count one active identity, not two members', () => {
  const p = concurrency(
    [
      { agent: 'a', start: 0, end: 10 },
      { agent: 'a', start: 5, end: 20 },
      { agent: 'b', start: 12, end: 16 },
      { agent: 'c', start: 14, end: null },
    ],
    25,
  );
  assert.ok(p);
  assert.deepEqual(p.wallMs, { 0: 5, 1: 16, 2: 4 });
  assert.equal(p.overlapMs, 4);
  assert.equal(p.incomplete, 1);
});

test('C02 same event in delivery, run and native is counted once, disagreement is isolated', () => {
  const original = inventory().runs[1];
  const root = temp();
  const run = { events: [{ seq: 0, type: 'call', id: 'one', name: 'team_list' }] };
  const row = {
    ...original,
    privateRoot: root,
    fileAllowlist: ['run.json', 'delivery.json', 'native.jsonl'],
  };
  writeFileSync(join(root, 'run.json'), JSON.stringify(run));
  writeFileSync(join(root, 'delivery.json'), JSON.stringify({ run }));
  writeFileSync(join(root, 'native.jsonl'), JSON.stringify(run.events[0]));
  const read = () => decode(snapshot({ schema: 1, runs: [row] })[0]);
  const first = read();
  assert.ok('native' in first);
  assert.equal(first.native.length, 1);
  writeFileSync(join(root, 'native.jsonl'), JSON.stringify({ ...run.events[0], name: 'changed' }));
  assert.equal(read().availability, 'mismatch');
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'run.json'), 'utf8')), run);
});

test('C03/C11 historical Pi, older and variant arms, controls and condition prefixes never pool', () => {
  const d = temp(),
    input = join(d, 'manifest.json');
  const rows = [
    ['412', 'L2', 'historical'],
    ['other', 'L-Codex', 'historical'],
    ['417', 'L', 'controlled'],
    ['414', 'source-L', 'historical'],
    ['414', 'source-A', 'historical'],
    ['414', 'T', 'prefix'],
    ['417', 'T', 'stress'],
    ['other', 'S', 'replay'],
    ['414', 'L', 'rescore'],
  ].map(([cohort, program, traffic], i) => ({
    expId: 'isolated-' + i,
    program,
    cohort,
    traffic,
    fileAllowlist: [],
    privateRoot: d,
  }));
  writeFileSync(input, JSON.stringify({ schema: 1, runs: rows }));
  const items = snapshot({ schema: 1, runs: rows }).map(decode);
  assert.ok(items.every((x: { availability: string }) => x.availability === 'excluded'));
  assert.equal(items[0].variant, 'L2');
  assert.equal(items[1].variant, 'L-Codex');
  assert.equal(inventory().runs.find((r: { program: string }) => r.program === 'L')?.client, 'pi');
  assert.equal(inventory().runs.length, 7);
  assert.equal(
    inventory().runs.reduce((n: number, r: { attempts: number }) => n + r.attempts, 0),
    1255,
  );
});
test('C12 recomputation ignores fake cache and refuses changed snapshots, outputs never reveal body or path', () => {
  const d = temp(),
    manifest = join(d, 'manifest.json');
  const row = inventory().runs[3];
  const sentinel = 'PRIVATE_CANARY_NO_DISTRIBUTION';
  writeFileSync(join(d, 'delivery.json'), JSON.stringify({ prompt: sentinel, verified: true }));
  writeFileSync(
    manifest,
    JSON.stringify({ schema: 1, runs: [{ ...row, privateRoot: d, fileAllowlist: ['delivery.json'] }] }),
  );
  const inv = join(d, 'inventory'),
    stored = join(d, 'stored'),
    checked = join(d, 'checked'),
    report = join(d, 'report');
  assert.equal(run('inventory', '--out', inv).status, 0);
  assert.equal(run('ingest', '--inventory', inv, '--manifest', manifest, '--out', stored).status, 0);
  assert.equal(run('verify', '--dataset', stored, '--out', checked).status, 0);
  writeFileSync(
    join(checked, 'verdicts.jsonl'),
    JSON.stringify({ verified: true, status: 'PASS', sentinel }),
  );
  assert.equal(run('characterize', '--dataset', checked, '--out', report).status, 0);
  for (const file of ['summary.json', 'coverage.csv', 'R.md', 'per-run.csv', 'profiles.md', 'decision.md']) {
    const text = readFileSync(join(report, file), 'utf8');
    assert.ok(!text.includes(sentinel) && !text.includes(d));
  }
  assert.equal(JSON.parse(readFileSync(join(report, 'summary.json'), 'utf8')).imported, 0);
  writeFileSync(join(checked, 'private.gz'), 'changed');
  assert.notEqual(run('characterize', '--dataset', checked, '--out', join(d, 'other')).status, 0);
});
test('C12 sensitive tool fields, names and model identifiers never enter normalized output', () => {
  const d = sample();
  d.native[1].name = 'PRIVATE_CANARY';
  d.native[1].arguments = { text: 'PRIVATE_CANARY' };
  d.native[2].value = { status: 'PRIVATE_CANARY' };
  d.requests[1].actions[0].digest = 'PRIVATE_CANARY';
  d.requests[1].actions[1].digest = 'PRIVATE_CANARY';
  assert.ok(!JSON.stringify(summarize(d)).includes('PRIVATE_CANARY'));
});

test('D3 the retirement bound cannot shift releases or substitute missing identity evidence', async () => {
  const { admissionBound } = await import('./observations.mjs');
  const step = {
    object: 'retirement-1',
    declaredAtMs: 901,
    declarationToSettledMs: 5,
    settledToClosedMs: 6,
    successorObserved: false,
  };
  const row = {
    program: 'A',
    detail: { cutoffMs: 900, retireMs: [901] },
    witness: { status: 'PASS', handoffs: [step] },
  };
  const bound = admissionBound(row);
  assert.ok('eligibleWithInstantPostDeclaration' in bound);
  assert.equal(bound.eligibleWithInstantPostDeclaration, 0);
  assert.equal(admissionBound(row).savingsMs, null);
  step.declaredAtMs = 890;
  assert.equal(admissionBound(row).status, 'INCONCLUSIVE');
  row.detail.retireMs = [890];
  assert.equal(admissionBound(row).status, 'INCONCLUSIVE');
});

import { timelines } from './timelines.mjs';
test('no invented timeline points from missing or inconclusive chains', () => {
  const row = { program: 'A', detail: { retireMs: [null], cutoffMs: 900000 }, witness: { status: 'PASS' } };
  assert.equal(timelines([row]), null);
  const detail = { retireMs: [979897], cutoffMs: 900000 };
  assert.equal(timelines([{ ...row, detail, witness: { status: 'INCONCLUSIVE' } }]), null);
  assert.match(timelines([{ ...row, detail }]) ?? '', /979\.897/);
});

test('C05 missing response prevents a zero overlap estimate on a shared object', () => {
  const data = sample();
  data.native.pop();
  const { metrics } = summarize(data)!;
  assert.equal(metrics.objects[0].members, 2);
  assert.equal(metrics.objects[0].incomplete, 1);
  assert.equal(metrics.objects[0].peakMembers, null);
  assert.equal(metrics.objects[0].overlapMs, null);
});
test('C12 invalid source file counts cannot carry private text through a locally consistent score', async () => {
  const { assess } = await import('./scoring.mjs');
  const prefix = 'review/assessment/';
  const artifacts: any = {
    'evaluation-raw.json': 'raw',
    'report.json': 'report',
    'source-inventory.json': 'list',
    'submission.tar.gz': 'archive',
    'business-records.json': 'business',
  };
  const digests = Object.fromEntries(
    Object.entries(artifacts).map(([name, value]) => [prefix + name, value]),
  );
  digests['roster.json'] = 'roster';
  const inventory: any = { sha256: 'archive', inventory: { privateName: {} }, files: 1 };
  const files = {
    'roster.json': { branches: { branch: { tests: ['case'] } } },
    'review/binding.json': { id: 'A', head: 'head', exp: 'EXP-20261228-09' },
    'delivery.json': { run: { frozen: { head: 'head' } } },
    [prefix + 'receipt-integrity.json']: { artifacts },
    [prefix + 'report.json']: {
      source: { sha256: 'archive' },
      inputs: { testsSha256: 'roster' },
      official: { rawSha256: 'raw', denominator: 1, passed: 1 },
    },
    [prefix + 'evaluation-raw.json']: {
      test_results: [{ branch: 'branch', name: 'case', status: 'passed' }],
    },
    [prefix + 'source-inventory.json']: inventory,
  };
  const check = () => assess({ program: 'A', files, digests });
  assert.equal(check().status, 'MATCH');
  for (const bad of ['PRIVATE_CANARY', {}, -1, 2, 1.1]) {
    inventory.files = bad;
    assert.doesNotMatch(JSON.stringify(check()), /PRIVATE_CANARY|privateName/);
    assert.equal(check().status, 'MISMATCH');
  }
});
