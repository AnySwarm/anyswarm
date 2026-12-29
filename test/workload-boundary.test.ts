import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const modulePath = pathToFileURL(resolve('benchmarks/workload/observer/boundary.mjs')).href;
const { verifyBoundary, compareBoundary } = await import(modulePath);
const base = () => ({
  requested: 1025,
  reads: 1025,
  wrongValues: 0,
  inputs: [1, 2],
  control: [1, 2],
  callbackOverlap: false,
  outcome: 'completed',
  execution: 'stopped',
  resources: 'released',
  unresolved: 0,
  allocations: 1,
  releases: 1,
  residualDirectories: 0,
  staleCursor: 'GAP',
  evidence: 'complete',
  recordVerdict: 'consistent',
  omitted: 0,
});

test('boundary evidence needs actual reads, identity progression, lifecycle and observer gap', () => {
  assert.equal(verifyBoundary(base()).status, 'PASS');
  for (const altered of [
    { reads: 1024 },
    { wrongValues: 1 },
    { inputs: [1, 1] },
    { control: [2, 1] },
    { callbackOverlap: true },
    { outcome: 'cancelled' },
    { execution: 'unknown' },
    { resources: 'pending' },
    { unresolved: 1 },
    { releases: 0 },
    { residualDirectories: 1 },
    { staleCursor: 'done' },
    { omitted: 1 },
  ])
    assert.equal(verifyBoundary({ ...base(), ...altered }).status, 'FAIL');
});

test('archive overflow reports incomplete evidence while preserving independently checked business progression', () => {
  const overflow = {
    ...base(),
    requested: 65537,
    reads: 65537,
    omitted: 20,
    evidence: 'partial',
    recordVerdict: 'inconclusive',
  };
  assert.equal(verifyBoundary(overflow).status, 'PASS');
  assert.equal(verifyBoundary({ ...overflow, recordVerdict: 'consistent' }).status, 'FAIL');
  assert.equal(verifyBoundary({ ...overflow, omitted: 0 }).status, 'FAIL');
  assert.equal(compareBoundary(base(), { ...base(), observer: 'lagged' }).status, 'MATCH');
  assert.equal(compareBoundary(base(), { ...base(), inputs: [1] }).status, 'DIVERGED');
});
