// Inventory checks are deliberately separate from behavior checks.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
const root = process.env.M21_REFERENCE_ROOT
const specs = {
  B: [5, 'board', ['board']],
  L: [18, 'legion', ['reference/legion/team']],
  G: [7, 'compiler', ['reference/compiler/program']],
  A: [16, 'agensh', ['reference/agensh/program', 'reference/agensh/autonomous']],
  S: [8, 'scalemas', ['reference/scalemas/program']],
  R: [7, 'research', ['reference/research/program', 'reference/research/live']],
  T: [9, 'teams', ['reference/teams/program', 'reference/teams/live']],
  X: [4, null, []]
}
const local = async path => readFile(new URL('../' + path, import.meta.url), 'utf8')
const ids = Object.entries(specs).flatMap(([letter, [n]]) =>
  Array.from({ length: n }, (_, i) => letter + String(i + 1).padStart(2, '0')))
const tokens = source => [/\.mount\(/g, /\.bind\(/g, /\.watch\(/g, /\b(?:request\(|initial\(|requestId:)/g]
  .map(re => source.match(re)?.length ?? 0)

test('all 74 checklist rows occur exactly once in program order', async () => {
  const rows = (await local('acceptance.md')).split('\n')
    .flatMap(line => line.match(/^(?:\| |- \[ \] \*\*)([BLGASRTX]\d{2})\b/)?.[1] ?? [])
  assert.deepEqual(rows, ids)
})

test('author modules have no direct mount, bind, watch or request plumbing', async () => {
  for (const [, name] of Object.values(specs)) {
    if (!name) continue
    const source = await local('programs/' + name + (name === 'agensh' ? '.ts' : '.mjs'))
    assert.deepEqual(tokens(source), [0, 0, 0, 0], name)
  }
})

test('pinned #415 inputs and lexical baseline (no candidate is executed)', { skip: !root }, async t => {
  const cases = []
  const totals = [0, 0, 0, 0]
  for (const [id, [, name, paths]] of Object.entries(specs)) {
    cases.push(...JSON.parse(await readFile(join(root, 'benchmarks/fidelity/cases', id + '.json'), 'utf8')))
    if (!name) continue
    const texts = await Promise.all(paths.map(p =>
      readFile(join(root, 'examples/swarm-program/expressiveness', p + '.ts'), 'utf8')))
    let source = texts.join('\n')
    if (id === 'B') source = source.slice(source.indexOf('export function boardProgram'), source.indexOf('export function verifyBoard'))
    const row = tokens(source)
    row.forEach((n, i) => { totals[i] += n })
    t.diagnostic(id + ' · ' + row.join('/') + ' → 0/0/0/0')
  }
  assert.deepEqual(cases.map(c => c.id).sort(), [...ids].sort())
  const vectors = cases.flatMap(c => c.vectors)
  const followup = cases.find(c => c.id === 'B05').vectors.some(v => v.name === 'missing_final')
  const expected = followup ? [74, 155, 527, 163] : [74, 141, 419, 134]
  assert.deepEqual([cases.length, vectors.length, vectors.flatMap(v => v.checks).length,
    cases.flatMap(c => c.faults).length], expected)
  assert.deepEqual(totals, followup ? [13, 13, 1, 61] : [13, 13, 8, 63])
})
