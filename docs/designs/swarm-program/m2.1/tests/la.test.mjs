// These checks drive the Program callbacks directly. No model, transport or service runs.
// Optional source probes import only the two standalone #415 policy classes.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'
import { port, medium, event } from './port.mjs'
import { legion } from '../programs/legion.mjs'
import { agensh, collaboration } from '../programs/agensh.mjs'

const root = process.env.M21_REFERENCE_ROOT
const optional = { skip: !root && 'Set M21_REFERENCE_ROOT to the #415 source checkout' }
async function policy(path) {
  const ts = await readFile(join(root, 'examples/swarm-program/expressiveness/reference', path), 'utf8')
  const js = stripTypeScriptTypes(ts, { mode: 'transform' })
  return import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))
}

const team = {
  names: ['red', 'blue', 'gold', 'green'], board: medium('message_board'), git: medium('local_workspace'),
  now: () => 0, prompts: { first: 'start', ordinary: 'continue', recovery: 'resume', final: 'build' }
}

test('L · a requested turn spends no delivery credit, correlate acceptance and terminal by turn', async () => {
  const s = port(), calls = []
  const cmd = { agent: 'red', phase: 'loop', round: 1, reason: 'start', messages: [] }
  const loop = {
    tick: () => [cmd], status: () => ({ state: 'running' }),
    delivered(c, t) { calls.push(['accepted', c, t]); return true },
    complete(c) { calls.push(['settled', c]); return true }
  }
  const program = legion({ ...team, loop })
  await program.setup(s)
  assert.equal(program.tickMs, 1000)
  assert.deepEqual(s.spawned.map(x => x.use), team.names.map(() => [team.board, team.git]))
  assert.deepEqual(calls, [])
  const [input] = s.inputs
  await assert.rejects(program.onEvent(s, { ...event('accepted', input), agent: s.spawned[1].agent }))
  assert.deepEqual(calls, [])
  await program.onEvent(s, event('accepted', input, 25))
  await program.onEvent(s, event('settled', input, 40))
  await program.onEvent(s, event('settled', input, 45))
  assert.deepEqual(calls, [['accepted', cmd, 25], ['settled', cmd]])
})

test('L · synchronous FULL and later refusal both return the matching command to policy', async () => {
  // This proves the hook is called, not that #415 TeamLoop.deferred restores all L11 state.
  for (const full of [true, false]) {
    const s = port(), returned = []
    const cmd = { agent: 'red', phase: 'loop', round: 1, reason: 'wake: mention', messages: [19] }
    const loop = { tick: () => [cmd], status: () => ({}), deferred: c => returned.push(c) }
    if (full) s.input = async () => { throw Object.assign(Error('full'), { code: 'FULL' }) }
    const program = legion({ ...team, loop })
    await program.setup(s)
    if (!full) await program.onEvent(s, event('refused', s.inputs[0], 30))
    assert.deepEqual(returned, [cmd])
    assert.deepEqual(s.finishes, [])
  }
})

test('L · #415 TeamLoop keeps the periodic clock and distinguishes skipped final from done', optional, async () => {
  const { TeamLoop } = await policy('legion/loop.ts')
  const s = port(), loop = new TeamLoop(team.names)
  const p = legion({ ...team, loop })
  const tick = at => p.onEvent(s, { kind: 'tick', at })
  async function round(start, end, count = 4) {
    const inputs = s.inputs.slice(-4)
    for (const input of inputs) await p.onEvent(s, event('accepted', input, start))
    for (const input of inputs.slice(0, count)) await p.onEvent(s, event('settled', input, end))
  }
  await p.setup(s)
  assert.equal(s.inputs.length, 4)
  await round(0, 60_000)
  loop.notice('blue', { kind: 'channel', message: 7, from: 'red', thread: 7 }, 100_000)
  for (const t of [102_000, 1_199_999]) await tick(t)
  assert.equal(s.inputs.length, 4)
  await tick(1_200_000)
  assert.equal(s.inputs.length, 8)
  assert.deepEqual(s.inputs[5].value.messages, [7])
  assert.equal(s.inputs[5].value.round, 2)
  await round(1_200_000, 1_201_000)
  await tick(7_200_000)
  assert.deepEqual(s.inputs.slice(8).map(i => i.value.prompt), team.names.map(() => 'build'))
  await round(7_200_000, 7_201_000, 3)
  await tick(8_399_999)
  assert.deepEqual([s.stops, s.finishes], [[], []])
  await tick(8_400_000)
  assert.deepEqual(s.stops, [s.spawned[3].agent])
  assert.equal(s.finishes[0].final_done, 3)
  assert.equal(s.finishes[0].agents.green.final, 'skipped')
})

test('L · #415 TeamLoop merges mentions into a targeted wake without another ordinary round', optional, async () => {
  const { TeamLoop } = await policy('legion/loop.ts')
  const s = port(), loop = new TeamLoop(team.names)
  const p = legion({ ...team, loop })
  await p.setup(s)
  for (const input of s.inputs) await p.onEvent(s, event('accepted', input, 0))
  for (const input of s.inputs) await p.onEvent(s, event('settled', input, 60_000))
  loop.notice('blue', { kind: 'mention', message: 3, from: 'red', thread: 3 }, 100_000)
  loop.notice('blue', { kind: 'mention', message: 4, from: 'green', thread: 4 }, 101_000)
  await p.onEvent(s, { kind: 'tick', at: 102_000 })
  assert.equal(s.inputs.length, 4)
  await p.onEvent(s, { kind: 'tick', at: 103_000 })
  assert.equal(s.inputs.length, 5)
  const { agent, value } = s.inputs[4]
  assert.deepEqual([agent.name, value.messages, value.prompt, value.round], ['blue', [3, 4], 'continue', 1])
})

test('L · #415 TeamLoop waits one minute before nudging an interrupted worker', optional, async () => {
  const { TeamLoop } = await policy('legion/loop.ts')
  const s = port(), loop = new TeamLoop(team.names)
  const p = legion({ ...team, loop, tickMs: 500 })
  assert.equal(p.tickMs, 500)
  await p.setup(s)
  for (const input of s.inputs) await p.onEvent(s, event('accepted', input, 0))
  await p.onEvent(s, event('cancelled', s.inputs[2], 1000))
  await p.onEvent(s, { kind: 'tick', at: 60_999 })
  assert.equal(s.inputs.length, 4)
  await p.onEvent(s, { kind: 'tick', at: 61_000 })
  assert.equal(s.inputs.length, 5)
  const { agent, value } = s.inputs.at(-1)
  assert.deepEqual([agent.name, value.phase, value.prompt], ['gold', 'resume', team.prompts.recovery])
})

const context = medium('context'), messages = medium('messages')
const identity = (slot, generation = 1) => ({
  slot, generation, account: slot + '-g' + generation, profile: 'worker', kickoff: 'start-' + slot + '-' + generation
})
const seat = identity('worker1')
const one = {
  initial: [seat], register: async () => {}, context, media: [messages], now: () => 0,
  clock: { kickoffTimes: () => [0], end: 3_600_000, canAdmit: at => at < 2_700_000 },
  retired: async () => true, revoke: async () => {}, inbox: { peek: async () => undefined }
}
test('A · controlled collaboration gives members the Board without assigning work', async () => {
  const s = port()
  const members = ['a', 'b'].map(name => ({ name, profile: 'peer', input: name + ' goal' }))
  const p = collaboration({ members, context })
  await p.setup(s)
  assert.deepEqual(s.spawned.map(x => [x.name, x.use, x.prompt]), members.map(m => [m.name, [context], m.input]))
  assert.equal(p.onEvent, undefined)
})

test('A · FULL kickoff stays first, delivery carries the receipt and stale completion cannot retire this turn', async () => {
  const s = port(), dispatch = s.input.bind(s), ended = []
  const item = { value: 'inbox body', receipt: { id: 'private-id' } }
  let full = true, peeks = 0, t = 0
  s.input = async (...args) => {
    if (full) { full = false; throw Object.assign(Error('full'), { code: 'FULL' }) }
    return dispatch(...args)
  }
  const p = agensh({
    ...one, retryFull: true, now: () => t, settled: id => ended.push(id), retired: async () => false,
    inbox: { async peek(id) { assert.equal(id, seat); peeks++; return item } }
  })
  const feed = async e => { t = e.at; await p.onEvent(s, e) }
  await p.setup(s)
  await feed({ kind: 'open', at: 0 })
  assert.equal(s.inputs.length, 0)
  await feed({ kind: 'tick', at: 1000 })
  await feed({ kind: 'tick', at: 2000 })
  await feed({ kind: 'tick', at: 3000 })
  assert.deepEqual(s.inputs.map(i => i.value), [seat.kickoff])
  assert.equal(peeks, 0)
  const kickoff = s.inputs[0]
  await feed(event('accepted', kickoff, 3100))
  await feed(event('settled', kickoff, 3500))
  assert.equal(peeks, 1)
  assert.deepEqual([s.inputs[1].value, s.inputs[1].options.delivery], [item.value, item.receipt])
  await feed(event('settled', kickoff, 3600))
  assert.deepEqual(ended, [seat])
  assert.equal(s.inputs.length, 2)
  assert.equal(peeks, 1)
})

test('A · cancellation or unknown input cannot activate a successor', async () => {
  for (const kind of ['cancelled', 'unknown']) {
    const s = port(), p = agensh(one)
    await p.setup(s)
    await p.onEvent(s, { kind: 'open', at: 0 })
    await assert.rejects(p.onEvent(s, event(kind, s.inputs[0])), /Unconfirmed Agensh turn/)
    assert.deepEqual([s.spawned.length, s.stops, s.finishes], [1, [], []])
  }
})

test('A · no revocation or replacement when the old writer cannot confirm stop', async () => {
  const s = port(), attempts = []
  s.stop = async () => { throw Error('stop pending') }
  const p = agensh({ ...one, revoke: () => attempts.push('revoke'), replace: () => attempts.push('replace') })
  await p.setup(s)
  await p.onEvent(s, { kind: 'open', at: 0 })
  await p.onEvent(s, event('accepted', s.inputs[0]))
  await assert.rejects(p.onEvent(s, event('settled', s.inputs[0], 0)), /stop pending/)
  assert.deepEqual(attempts, [])
  assert.equal(s.spawned.length, 1)
})

test('A · reject stale generation, wrong seat, reused account and late admission', async () => {
  const next = { ...identity(seat.slot, 2), admittedAt: 1000 }
  for (const patch of [{ generation: 1 }, { slot: 'worker2' }, { account: seat.account }, { admittedAt: 2_700_000 }]) {
    const s = port()
    const p = agensh({ ...one, replace: async () => ({ ...next, ...patch }) })
    await p.setup(s)
    await p.onEvent(s, { kind: 'open', at: 0 })
    await p.onEvent(s, event('accepted', s.inputs[0]))
    await assert.rejects(p.onEvent(s, event('settled', s.inputs[0])), /Invalid successor/)
    assert.equal(s.spawned.length, 1)
  }
})

test('A · freeze the deadline head before stopping, revoke before archiving that exact head', async () => {
  const s = port(), calls = []
  let head = 'deadline', t = 0
  s.stop = async agent => { calls.push(['stop', agent.name]); head = 'late' }
  const p = agensh({
    ...one, now: () => t,
    freeze: async at => { calls.push(['freeze', at]); return head },
    revoke: async who => calls.push(['revoke', who.account]),
    archive: async frozen => { t += 2000; calls.push(['archive', frozen]) }
  })
  await p.setup(s)
  await p.onEvent(s, { kind: 'open', at: 0 })
  t = one.clock.end
  await p.onEvent(s, { kind: 'tick', at: t })
  assert.deepEqual(calls, [['freeze', one.clock.end], ['stop', seat.account], ['revoke', seat.account], ['archive', 'deadline']])
  assert.deepEqual(s.finishes, [{ deadline: one.clock.end, frozen: 'deadline' }])
  assert.equal(s.inputs.length, 1)
})

test('A · #415 RunClock staggers the initial four kickoffs on one deadline', optional, async () => {
  const { RunClock } = await policy('agensh/control.ts')
  const s = port(), clock = new RunClock(0, 3_600_000)
  const initial = Array.from({ length: 4 }, (_, i) => identity('w' + i))
  let t = 0
  const p = agensh({ ...one, initial, clock, now: () => t, inbox: { peek: () => assert.fail('busy seat') } })
  await p.setup(s)
  assert.deepEqual(s.inputs, [])
  assert.ok(s.spawned.every(x => x.use[0] === context && x.use[1] === messages))
  for (const at of [0, 29_999, 30_000, 60_000, 90_000]) {
    t = at
    await p.onEvent(s, { kind: t ? 'tick' : 'open', at })
    assert.deepEqual(s.inputs.map(i => i.value), initial.slice(0, 1 + Math.floor(t / 30_000)).map(i => i.kickoff))
    for (const i of s.inputs) s.busy.add(i.agent.id)
  }
})

test('A · #415 RunClock allows pre-approved late connection, closes admission at the boundary', optional, async () => {
  const { RunClock } = await policy('agensh/control.ts')
  for (const at of [2_699_999, 2_700_000]) {
    const s = port(), clock = new RunClock(0, 3_600_000), actions = []
    let t = 0
    const p = agensh({
      ...one, clock, now: () => t,
      revoke: id => { assert.equal(s.stops[0], s.spawned[0].agent); actions.push(['revoke', id.account]) },
      replace(id, key, time) {
        actions.push(['replace', id.account, time])
        const ok = clock.admit(id.slot, key, time)
        t += 50
        if (ok) return { ...identity(id.slot, ok.generation), admittedAt: ok.admittedAt }
      }
    })
    await p.setup(s)
    await p.onEvent(s, { kind: 'open', at: 0 })
    const first = s.inputs[0]
    await p.onEvent(s, event('accepted', first, 0))
    t = at
    await p.onEvent(s, event('settled', first, at))
    assert.deepEqual(actions, [['revoke', seat.account], ['replace', seat.account, at]])
    const expected = at < 2_700_000 ? [seat.kickoff, identity(seat.slot, 2).kickoff] : [seat.kickoff]
    assert.deepEqual(s.inputs.map(i => i.value), expected)
    assert.equal(s.spawned.length, expected.length)
    await p.onEvent(s, event('settled', first, t))
    assert.equal(actions.length, 2)
  }
})

test('A · bind the member to its current account before either generation starts', async () => {
  const s = port(), bindings = []
  const p = agensh({
    ...one, register(member, id) {
      assert.equal(s.inputs.length, bindings.length)
      bindings.push([member.id, id.account])
    },
    replace: () => ({ ...identity(seat.slot, 2), admittedAt: 0 })
  })
  await p.setup(s)
  await p.onEvent(s, { kind: 'open', at: 0 })
  await p.onEvent(s, event('accepted', s.inputs[0]))
  await p.onEvent(s, event('settled', s.inputs[0]))
  assert.equal(s.inputs.length, 2)
  assert.deepEqual(bindings, s.inputs.map(x => [x.agent.id, x.agent.name]))
  assert.notEqual(bindings[0][1], bindings[1][1])
})

test('A · baseline propagates FULL, executor refusal remains a failed turn, never an accepted kickoff', async () => {
  const s = port(), p = agensh(one)
  await p.setup(s)
  s.input = async () => { throw Object.assign(Error('full'), { code: 'FULL' }) }
  await assert.rejects(p.onEvent(s, { kind: 'open', at: 0 }), { code: 'FULL' })
  const next = port(), outcomes = []
  const q = agensh({ ...one, retired: () => false, settled: (id, failed) => outcomes.push([id, failed]) })
  await q.setup(next)
  await q.onEvent(next, { kind: 'open', at: 0 })
  await q.onEvent(next, event('refused', next.inputs[0]))
  await q.onEvent(next, { kind: 'tick', at: 2000 })
  assert.deepEqual(outcomes, [[seat, true]])
  assert.equal(next.inputs.length, 1)
})
