// Pass the comparison directory and the directory containing node_modules/prettier 3.6.2.
import { createRequire } from 'node:module'
import { resolve, join } from 'node:path'
import { readFileSync, readdirSync } from 'node:fs'
import assert from 'node:assert/strict'
const root = resolve(process.argv[2])
const require = createRequire(join(resolve(process.argv[3]), 'package.json'))
const prettier = require('prettier')
assert.equal(prettier.version, '3.6.2')
const author = 'examples/swarm-program/expressiveness/reference/agensh/'
const deployment = 'benchmarks/fidelity/candidate/agensh/'
const lines = (t) => t.replace(/\n$/, '').split('\n')
const useful = (t) => lines(t).filter((x) => x.trim() && !/^\s*(?:\/\/|\/\*|\*|#(?:\s|!))/.test(x))
const sums = (items) => items.reduce((a, b) => a.map((v, i) => v + b[i]), [0, 0, 0])
const layer = {
  policy: ['program', 'autonomous', 'agensh'],
  rules: ['control'],
  agent: ['instructions', 'native-worker', 'tools'],
  medium: ['board', 'notices', 'delivery', 'mattermost'],
  identities: ['platform', 'repository'],
  composition: ['system'],
  prototype: ['sdk'],
}
async function count(side) {
  const groups = {},
    rows = []
  const source = (path) => readFileSync(join(root, side, path), 'utf8')
  async function file(group, path) {
    const raw = source(path)
    const formatted = path.endsWith('.ts')
      ? await prettier.format(raw, { parser: 'typescript', singleQuote: true, printWidth: 110 })
      : raw
    function record(category, part, a, b) {
      const metrics = [lines(a).length, useful(b).length, useful(b).join('').replace(/\s/g, '').length]
      groups[category] = sums([groups[category] ?? [0, 0, 0], metrics])
      rows.push({ group: category, path, part, physical: metrics[0], sloc: metrics[1], chars: metrics[2] })
    }
    if (group !== 'composition') return record(group, 'all', raw, formatted)
    const split = (t) => {
      const a = t.indexOf('  attached(): '),
        b = t.indexOf('  environment(base:'),
        c = t.indexOf('  async close(')
      assert.ok(a > 0 && a < b && b < c)
      return [t.slice(0, a) + t.slice(c), t.slice(a, b), t.slice(b, c)]
    }
    const x = split(raw),
      y = split(formatted)
    record('composition', 'rest', x[0], y[0])
    record('medium', 'attached', x[1], y[1])
    record('agent', 'environment + tools', x[2], y[2])
    assert.equal(
      useful(formatted).length,
      y.reduce((n, t) => n + useful(t).length, 0),
    )
  }
  const names = readdirSync(join(root, side, author))
    .filter((n) => n.endsWith('.ts'))
    .sort()
  for (const name of names) {
    const group = Object.keys(layer).find((k) => layer[k].includes(name.slice(0, -3)))
    assert.ok(group, 'Unclassified file: ' + name)
    await file(group, author + name)
  }
  for (const name of ['deploy', 'live', 'services']) await file('deployment', deployment + name + '.ts')
  await file('entry', deployment + 'launch.ts')
  for (const path of [
    'examples/swarm-program/expressiveness/common.ts',
    'benchmarks/expressiveness/route.ts',
    'benchmarks/expressiveness/network.ts',
    'benchmarks/fidelity/live/types.ts',
  ])
    await file('shared', path)
  if (side !== 'after') await file('turns', 'examples/swarm-program/expressiveness/reference/turns.ts')
  for (const path of [
    'benchmarks/expressiveness/images/Dockerfile',
    'benchmarks/expressiveness/images/build.mjs',
    'benchmarks/fidelity/images/build.mjs',
    'benchmarks/expressiveness/evaluation/catalog.py',
  ])
    await file('images', path)
  const sum = (names) => sums(names.map((k) => groups[k] ?? [0, 0, 0]))
  const app = Object.keys(layer)
    .filter((k) => k !== 'prototype')
    .concat('deployment', 'entry')
  const shared = ['shared', 'turns', 'images']
  const totals = {
    author: sum(app),
    withDependencies: sum([...app, ...shared]),
    total: sum([...app, ...shared, 'prototype']),
  }
  return { groups, totals, rows }
}
const results = {}
for (const side of ['before', 'direct', 'after']) results[side] = await count(side)
if (process.argv.includes('--json')) console.log(JSON.stringify(results, null, 2))
else {
  const columns = Object.values(results).map((x) => ({ ...x.groups, ...x.totals }))
  console.log('group · [physical, normalized SLOC, compact chars] · before / direct / after')
  for (const key of new Set(columns.flatMap((x) => Object.keys(x))))
    console.log(key, ...columns.map((x) => x[key] ?? [0, 0, 0]))
}
