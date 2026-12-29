// Node 24. Supply a trusted #415 checkout after npm run build.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkHistory, checkExpiredNotice } from './history.mjs'
import { checkLegion, checkLegionHistory, checkDeferred } from './legion.mjs'
const dist = resolve(process.argv[2] || '.', 'dist')
const load = (rel) => import(pathToFileURL(join(dist, rel)).href)
const { createHost, defineSwarm, openRecord } = await load('src/core/index.js')
const { localProvider, scriptExecutor } = await load('src/adapters/index.js')
const { waitForAny, activationStatus } = await load('src/build/index.js')
const { limits, request } = await load('examples/swarm-program/expressiveness/common.js')

for (const count of [32, 33])
  test('A05 · composed environment with ' + count + ' group posts', async (t) => {
    const { calls, error, sent, frames, notice, revoked, prompt } = await checkHistory(dist, count)
    t.diagnostic(JSON.stringify({ calls, sent, notice, revoked, error }))
    assert.equal(error, null)
    assert.equal(calls, 2)
    assert.deepEqual(revoked, ['t1', 't2'])
    assert.equal(notice, 'shown')
    assert.equal(frames[1].notice, true)
    assert.equal(frames[1].activation, 't2')
    assert.equal(frames[1].agent, 'ag1')
    assert.deepEqual(frames[1].ids, count === 33 ? Array.from({ length: 33 }, (_, i) => String(i + 1)) : [])
    if (count === 33) assert.ok(frames[1].reference && prompt.includes(frames[1].reference))
    assert.deepEqual(
      prompt.split('\n').filter((x) => /^post-\d+$/.test(x)),
      Array.from({ length: 32 }, (_, i) => 'post-' + (count - 31 + i)),
    )
  })
test('A04 · an expired notice lease cannot acknowledge the new delivery', async () => {
  assert.deepEqual(await checkExpiredNotice(dist), { active: true, deliveries: 0, state: 'leased' })
})
test('L11 · ordinary delivery during wake debounce', () => checkLegion(dist))
test('L11 · rolling notice window', () => checkLegionHistory(dist))
test('L11 · executor refusal preserves the old and next notice', () => checkDeferred(dist))

for (const end of ['settled', 'failed'])
  test('X · abort callback completes synchronously · ' + end, async () => {
    const executor = scriptExecutor(() => {})
    executor.dispatch = async (_a, _b, _c, _d, signal, done) => {
      signal.addEventListener('abort', () => done(end), { once: true })
      return 'accepted'
    }
    executor.status = async () => 'unknown'
    let turn
    const run = await createHost({ profiles: { peer: { executor, provider: localProvider() } } }).start(
      defineSwarm({
        name: 'synchronous-stop',
        async setup(s) {
          const peer = await s.spawn({ name: 'member', profile: 'peer' }, request('peer'))
          turn = await s.activate(peer, null, request('activate'))
        },
        async controller(c) {
          const result = await waitForAny(c, [turn], { signal: c.signal })
          const status = await activationStatus(c, turn)
          await c.finish([result.state, status.state, status.dispatch], request('done'))
        },
      }),
      null,
      limits(1),
      request('start'),
    )
    const report = await run.result()
    const record = openRecord(await run.exportRecord())
    const events = [...record.history()].filter((e) => e.subject?.id === turn.id)
    assert.deepEqual(
      events.map((e) => e.kind.split('.')[1]),
      ['queued', 'dispatched', 'accepted', end],
    )
    assert.deepEqual(report.result, [end, end, 'accepted'])
    assert.equal(record.verify().verdict, 'consistent')
  })
