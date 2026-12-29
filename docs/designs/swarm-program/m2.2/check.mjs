// Normative, synthetic examples only. No model, service, private logs or runner.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

function example(name) {
  return JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'))
}
const plan = example('plan.json')
const cases = example('cases.json')
assert.equal(plan.schema, 1)
assert.equal(plan.kind, 'proposal-only')
assert.equal(plan.defaultTier, 'offline')
assert.equal(plan.authorizedModelAttempts, 0)
assert.equal(plan.allowLive, false)
assert.equal(plan.oneAtATime, true)
assert.equal(plan.maxSimultaneousMembers, 4)
assert.equal(plan.automaticReruns, 0)
const all = plan.history.arms
assert.equal(all.length, 7)
assert.equal(all.map(x => x.id).sort().join(''), 'ABGLRST')
assert.equal(plan.history.sourceControls.length, 2)
assert.deepEqual(all.filter(x => x.client === 'pi').map(x => x.id), ['L'])

function totals(rows) {
  const sum = f => rows.reduce((n, x) => n + f(x), 0)
  return [sum(x => x.minutes), sum(x => x.seats * x.minutes),
    sum(x => x.attempts), sum(x => x.complete)]
}
assert.deepEqual(totals(all), [122, 473, 1255, 1250])
assert.deepEqual(totals(all.filter(x => x.client === 'codex')), [92, 353, 505, 501])
assert.deepEqual(totals([...all, ...plan.history.sourceControls]), [182, 713, 1644, 1637])
assert.deepEqual(plan.proposals.map(x => x.tier), ['offline', 's-only', 't-only', 't-then-s'])
for (const [i, tier] of plan.proposals.entries()) {
  assert.equal(tier.order.join(''), ['', 'S', 'T', 'TS'][i])
  assert.deepEqual(Object.keys(tier.attemptCaps).sort(), [...tier.order].sort())
  const selected = tier.order.map(id => {
    const arm = all.find(a => a.id === id)
    assert.equal(arm.client, 'codex')
    assert.ok(arm.seats <= plan.maxSimultaneousMembers)
    assert.equal(tier.attemptCaps[id], id === 'T' ? 96 : 32)
    return arm
  })
  assert.deepEqual(totals(selected).slice(0, 2), [tier.teamMinutes, tier.seatMinutes])
  assert.equal(Object.values(tier.attemptCaps).reduce((a, b) => a + b, 0), tier.totalAttempts)
}

// Step tuple: ID, duration, required predecessors, release time, removable wait.
// Interventions change only the marked duration, never the release time.
function critical(row) {
  const nodes = new Map(row.steps.map(step => [step[0], step]))
  if (nodes.size !== row.steps.length) return 'INVALID'
  function end(reduced) {
    const pending = new Set(), finished = new Map()
    function visit(id) {
      if (finished.has(id)) return finished.get(id)
      if (!nodes.has(id)) throw Error('INCONCLUSIVE')
      if (pending.has(id)) throw Error('INVALID')
      const [, cost, prev, gate, remove] = nodes.get(id)
      if (cost < 0 || gate < 0 || remove < 0 || remove > cost) throw Error('INVALID')
      pending.add(id)
      const value = Math.max(gate, ...prev.map(visit)) + cost - (reduced ? remove : 0)
      pending.delete(id)
      finished.set(id, value)
      return value
    }
    return visit(row.target)
  }
  try {
    const base = end(false), changed = end(true)
    return [base, changed, base - changed]
  } catch (error) {
    if (['INCONCLUSIVE', 'INVALID'].includes(error.message)) return error.message
    throw error
  }
}
function union({ spans }) {
  let end = -Infinity, total = 0
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    assert.ok(a <= b)
    total += Math.max(0, b - Math.max(a, end))
    end = Math.max(end, b)
  }
  return total
}
function opportunity({ ready, observed, closed, clockComparable, gap }) {
  if (!clockComparable || gap) return ['unknown', null]
  if ((observed ?? closed) < ready || (observed ?? closed) > closed) return ['invalid', null]
  return observed === null ? ['right-censored', closed - ready] : ['observed', observed - ready]
}
function burst({ stream }) {
  const longest = ignoreIO => {
    let n = 0, max = 0
    for (const e of stream) {
      if (ignoreIO && e === 'io') continue
      n = e === 'list' ? n + 1 : 0
      max = Math.max(max, n)
    }
    return max
  }
  return [longest(true), longest(false)]
}
// Integer synthetic units. This sequential oracle is not a live budget guard.
function ledger({ cap, units, ops }) {
  let balance = units, count = 0, frozen = false
  const held = new Map(), seen = new Set()
  return ops.map(([op, key, n]) => {
    if (op === 'reserve') {
      if (frozen || seen.has(key) || count >= cap || n > balance) return false
      count++
      balance -= n
      held.set(key, n)
      seen.add(key)
      return true
    }
    if (!held.has(key)) return false
    if (op === 'unknown') {
      frozen = true
      return true
    }
    assert.equal(op, 'settle')
    assert.ok(n >= 0 && n <= held.get(key))
    balance += held.get(key) - n
    held.delete(key)
    return true
  })
}

assert.equal(cases.kind, 'synthetic-only')
assert.equal(cases.schema, 1)
assert.equal(cases.unit, 'ms')
const seen = new Set()
for (const [group, fn] of Object.entries({
  paths: critical, intervals: union, opportunities: opportunity, bursts: burst, ledger
})) {
  for (const row of cases[group]) {
    assert.ok(!seen.has(row.id))
    seen.add(row.id)
    assert.deepEqual(fn(row), row.expected, row.id)
  }
}
assert.equal(seen.size, 19)
console.log('PASS · 7 historical arms, 4 proposal tiers, 19 synthetic cases, 0 upstream requests')
