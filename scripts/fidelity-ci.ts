// Fast, Linux-only, installed-package gate. There is no cache update command.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collect } from '../benchmarks/fidelity/collect.ts';
import { identity, stimulus, suite, type Observation } from '../benchmarks/fidelity/model.ts';
import { readLock, registry, checkSpec, specFile } from '../benchmarks/fidelity/registry.ts';
import { stage } from '../benchmarks/fidelity/stage.ts';
import { drive } from '../benchmarks/fidelity/process.ts';
import { assess } from '../benchmarks/fidelity/verify/proof.ts';
import { compareVector } from '../benchmarks/fidelity/verify/compare.ts';
import { inject } from '../benchmarks/fidelity/verify/mutation.ts';

const archive = process.env.ANYSWARM_TEST_PACKAGE_ARCHIVE;
assert.ok(archive && process.env.ANYSWARM_TEST_PACKAGE_SHA256, 'Supply the shared CI candidate');
const table = await registry(),
  lock = await readLock();
await checkSpec(specFile, table);
const proof = await mkdtemp(join(tmpdir(), 'fidelity-quick-'));
const rows = ['X01', 'X02', 'X04', 'G02', 'G04', 'S04', 'S05', 'R03', 'R07', 'T03'].map((id) => table.get(id)!);
const ref = join(proof, 'ref'),
  candidate = join(proof, 'candidate'),
  negative = join(proof, 'negative');
try {
  for (const side of ['ref', 'candidate'] as const) {
    const result = await collect({
      side,
      rows,
      variant: side === 'ref' ? 'reference' : 'default',
      out: join(proof, side),
      seed: '004141ad',
      lock,
      archive: side === 'candidate' ? archive : undefined,
    });
    assert.deepEqual(result.gaps, []);
  }
  const verify = () => assess(table, lock, { ref, candidate, negative, mode: 'verify' });
  const mutation = await assess(table, lock, { ref, candidate, negative, mode: 'mutate' });
  assert.equal(mutation.exit, 0, JSON.stringify(mutation.report.cases.filter((c) => c.verdict !== 'PASS')));
  const check = await verify();
  assert.equal(check.exit, 0);
  assert.equal(check.report.certified, false);
  assert.deepEqual(check, await verify());
  const all = await assess(table, lock, { ref, candidate, negative, mode: 'verify', strict: true });
  assert.equal(all.exit, 2);
  assert.equal(all.report.total, 74);
  assert.equal(all.report.certified, false);
  // An altered result or a renamed old scorer cannot promote a run.
  const fault = join(negative, 'X01', rows[0].faults[0].name, 'result.json');
  const original = JSON.parse(await readFile(fault, 'utf8'));
  await writeFile(fault, JSON.stringify({ ...original, actual: [] }));
  assert.equal((await verify()).exit, 2);
  const index = join(candidate, 'index.json');
  await writeFile(
    index,
    JSON.stringify({ ...JSON.parse(await readFile(index, 'utf8')), evaluator: '0'.repeat(64) }),
  );
  await assert.rejects(verify(), /Checker identity/);
} finally {
  await rm(proof, { recursive: true, force: true });
}

type Cached = {
  id: string;
  vector: string;
  source: string;
  input: string;
  events: Observation[];
  original: string;
};
const cached: Cached[] = JSON.parse(await readFile(join(suite, 'upstream-cache.json'), 'utf8'));
assert.deepEqual(
  cached.map((c) => c.id + '/' + c.vector),
  ['L04/idle', 'L04/channel', 'L08/mentionsThreads', 'A01/default', 'A07/ttl', 'A14/clock'],
);
const project = await stage(archive);
try {
  for (const item of cached) {
    const row = table.get(item.id)!,
      v = row.vectors.find((v) => v.name === item.vector)!;
    assert.equal(item.source, lock.upstream[item.id[0]].revision);
    assert.match(item.original, /^[a-f0-9]{64}$/);
    assert.equal(item.input, identity(stimulus(row, v, '15abcdef')));
    const run = async (variant: string) => {
      const result = await drive('candidate', row, v, '15abcdef', variant, project.base);
      assert.ok(!result.blocked && !result.failed && !result.inconclusive);
      assert.ok(result.installation?.checks.every((verdict) => verdict === 'consistent'));
      return result.events;
    };
    const observed = await run('default');
    assert.deepEqual(compareVector(row, v, item.events, observed), []);
    for (const f of row.faults.filter((m) => m.vector === v.name && !m.raw)) {
      const wrong = structuredClone(observed),
        e = wrong.find((o) => o.key === f.key)!;
      e.value = inject(e.value, f);
      assert.deepEqual(
        compareVector(row, v, item.events, wrong).map((p) => p.assertion),
        [f.key],
      );
    }
    if (item.id === 'L04') {
      const diff = compareVector(row, v, item.events, await run('legacy-l2'))[0];
      assert.equal(diff.assertion, 'promptsByTick');
      assert.equal(diff.logicalMs, 60_000);
    }
  }
  console.log(
    JSON.stringify({
      archive: project.install.archive,
      independent: rows.map((r) => r.id),
      cachedUpstream: cached.map((c) => c.id + '/' + c.vector),
      modelRequests: 0,
      certified: false,
    }),
  );
} finally {
  await rm(project.base, { recursive: true, force: true });
}
