// Exercise the authored Programs against a call recorder. Inject completions explicitly.
// No production scheduling, storage, tool routing, Git operations or model calls happen here.
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadReference } from './reference.mjs'
import { port, medium, event } from './port.mjs'
import { passiveBoard } from '../programs/board.mjs'
import { compiler } from '../programs/compiler.mjs'
import { scaleMAS } from '../programs/scalemas.mjs'

test('B · one private input per peer, no wake or success policy', async () => {
  const s = port()
  const fragments = ['red', 'blue', 'gold', 'green']
  const board = medium('board').only('read', 'write')
  const program = passiveBoard({ fragments, board })
  await program.setup(s)
  assert.deepEqual(s.spawned.map(({ name, profile, use }) => [name, profile, use]),
    fragments.map((_, i) => ['peer-' + i, 'peer', [board]]))
  assert.deepEqual(s.inputs.map(({ agent, value }) => [agent.name, value]),
    fragments.map((value, i) => ['peer-' + i, value]))
  assert.equal(program.onEvent, undefined)
  assert.equal(program.until, undefined)
  assert.deepEqual([s.alarms, s.stops, s.finishes], [[], [], []])
})

const git = { remote: 'file:///shared/compiler.git', prompt: 'Read TEAM.md and choose a task.' }

test('G · prepare before input, rotate one seat at a time, finish only after all final stops', async () => {
  const s = port()
  const prepared = []
  const program = compiler({
    ...git,
    async prepare(name, generation, member) {
      assert.equal(member.name, name + '-generation-' + generation)
      assert.equal(s.spawned.at(-1).agent, member)
      assert.ok(!s.inputs.some(input => input.agent === member))
      prepared.push(member)
    }
  })
  await program.setup(s)
  assert.equal(s.inputs.length, 3)
  const [a1, b1, c1] = s.inputs
  const settle = input => program.onEvent(s, event('settled', input))
  await settle(b1)
  const b2 = s.inputs[3]
  assert.deepEqual(s.stops, [b1.agent])
  assert.equal(b2.agent.name, 'beta-generation-2')
  assert.notEqual(b2.agent.id, b1.agent.id)
  await settle(b2)
  await settle(c1)
  await settle(a1)
  await settle(s.inputs[4])
  assert.deepEqual(s.finishes, [])
  await settle(s.inputs[5])
  assert.equal(s.inputs.length, 6)
  assert.deepEqual(s.inputs.map(i => i.agent), prepared)
  assert.equal(new Set(prepared.map(agent => agent.id)).size, 6)
  for (const { agent, value } of s.inputs) {
    assert.ok(value.startsWith(git.prompt + '\n'))
    assert.ok(value.includes(git.remote))
    assert.ok(value.endsWith('generation ' + agent.name.at(-1) + '.'))
  }
  assert.ok(s.spawned.every(spec => spec.profile === 'peer' && !spec.use?.length))
  assert.equal(new Set(s.stops.map(a => a.id)).size, 6)
  assert.deepEqual(s.finishes, [{ seats: 3, generations: 2 }])
})

test('G · reject a mismatched turn and wait for stop confirmation before replacement', async () => {
  const s = port()
  const program = compiler({ ...git, names: ['alpha', 'beta'] })
  await program.setup(s)
  const [a, b] = s.inputs
  assert.equal(program.failures ?? 'fail', 'fail')
  await assert.rejects(program.onEvent(s, { ...event('settled', a), agent: b.agent }))
  assert.deepEqual(s.stops, [])
  const stop = Promise.withResolvers()
  const called = Promise.withResolvers()
  s.stop = async member => { called.resolve(member); return stop.promise }
  const rotation = program.onEvent(s, event('settled', a))
  assert.equal(await called.promise, a.agent)
  assert.equal(s.spawned.length, 2)
  stop.reject(new Error('stop pending'))
  await assert.rejects(rotation, /stop pending/)
  assert.equal(s.spawned.length, 2)
  assert.deepEqual(s.finishes, [])
})

const peers = {
  members: ['red', 'blue'], prompt: 'Investigate',
  knowledge: medium('knowledge').only('publish_message', 'search_datastore', 'visit_messages'),
  resources: medium('resources').only('inspect_resource')
}

test('S · symmetric descriptors, explicit input override, steps only for settled initial turns', async () => {
  const s = port()
  const store = { messages: [], groupStep: 0, step() { this.groupStep++ } }
  const program = scaleMAS({ ...peers, store, memberPrompts: { blue: 'Inspect' } })
  await program.setup(s)
  assert.equal(program.until, 'initial-turns')
  assert.equal(program.failures ?? 'fail', 'fail')
  assert.deepEqual(s.spawned.map(({ name, profile, use }) => [name, profile, use]),
    peers.members.map(name => [name, 'peer', [peers.knowledge, peers.resources]]))
  assert.deepEqual(s.inputs.map(i => i.value), ['Investigate', 'Inspect'])
  const [red, blue] = s.inputs
  await program.onEvent(s, event('accepted', red))
  await s.input(red.agent, 'Follow-up')
  await program.onEvent(s, event('settled', s.inputs[2]))
  assert.equal(store.groupStep, 0)
  await program.onEvent(s, event('settled', blue))
  assert.equal(store.groupStep, 1)
  store.messages.push({ address: 'm0' })
  await program.onEvent(s, event('settled', red))
  assert.deepEqual(program.result(), { messages: 1, steps: 2 })
  assert.deepEqual(s.finishes, [])
})

test('S · the author can own the group clock', async () => {
  const s = port()
  const store = { messages: [], groupStep: 13, step: () => assert.fail('unexpected automatic step') }
  const program = scaleMAS({ ...peers, store, autoSteps: false })
  await program.setup(s)
  assert.deepEqual(s.inputs.map(i => i.value), [peers.prompt, peers.prompt])
  for (const input of s.inputs) await program.onEvent(s, event('settled', input))
  assert.deepEqual(program.result(), { messages: 0, steps: 13 })
})

const root = process.env.M21_REFERENCE_ROOT
test('S · optional #415 store retains its own budget, anonymity and citation decay', { skip: !root }, async () => {
  const { ScaleMASStore } = await loadReference('scalemas/store.ts')
  const store = new ScaleMASStore({
    members: peers.members, resources: [{ address: 'archive', text: 'Report' }], initialActions: { blue: 248 }
  })
  const s = port()
  const program = scaleMAS({ ...peers, store })
  await program.setup(s)
  const [red, blue] = s.inputs
  const first = { subtask: 'Date', artifact: 'Archive evidence', rationale: 'Source', references: [] }
  assert.equal(store.call(red.agent.name, 'publish_message', first).address, 'm0')
  if (typeof store.transact === 'function') {
    // New #415 draft path. Abort on the first weight write. No SQLite or receipt claim.
    const before = store.observe('counts')
    const tx = {
      get: () => undefined,
      put(key) { if (key === 'm0') throw Error('abort citation update') }
    }
    assert.throws(() => store.transact(tx, blue.agent.name, 'publish_message',
      { ...first, references: ['m0'], rationale: 'm0: compare the year' }), /abort citation update/)
    assert.deepEqual(store.observe('counts'), before)
    assert.deepEqual(store.observe('weights'), [0])
  }
  assert.equal(store.call(blue.agent.name, 'inspect_resource', { address: 'archive' }).text, 'Report')
  assert.equal(store.call(blue.agent.name, 'publish_message',
    { ...first, references: ['m0'], rationale: 'm0: compare the year' }).address, 'm1')
  assert.equal(store.call(blue.agent.name, 'search_datastore', { query: 'Archive' }).code, 'LIMIT')
  assert.equal(store.observe('counts').actions.blue, 250)
  assert.deepEqual(store.observe('weights'), [0.3, 0])
  await program.onEvent(s, event('settled', blue))
  assert.deepEqual(store.observe('weights'), [0.3 * 0.98, 0])
  const [visible] = store.call(red.agent.name, 'search_datastore', { query: 'Archive' }).messages
  assert.equal(visible.address, 'm0')
  assert.deepEqual(visible.referencedBy, ['m1'])
  assert.ok(!('author' in visible || 'weight' in visible || 'score' in visible))
  await program.onEvent(s, event('settled', red))
  assert.deepEqual(program.result(), { messages: 2, steps: 2 })
})
