import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const moduleUrl = (root) =>
  pathToFileURL(root + '/examples/swarm-program/expressiveness/reference/legion/loop.js').href
const members = ['agent-001', 'agent-002', 'agent-003', 'agent-004']
const target = members[1]
const mention = (loop, message, at) =>
  loop.notice(target, { kind: 'mention', message, thread: message, from: members[0] }, at)

function start(TeamLoop) {
  const loop = new TeamLoop(members)
  for (const cmd of loop.tick(0)) {
    assert.equal(loop.delivered(cmd, 0), true)
    assert.equal(loop.complete(cmd), true)
  }
  return loop
}

export async function checkLegion(root) {
  const { TeamLoop } = await import(moduleUrl(root))
  for (const refuse of [false, true]) {
    const loop = start(TeamLoop)
    const take = (at, send) => loop.tick(at, false, send).filter((cmd) => cmd.agent === target)
    mention(loop, 1, 1_199_000)
    assert.deepEqual(take(1_199_000), [])
    // A synchronous send refusal consumes neither the ordinary round nor the notice.
    if (refuse)
      assert.deepEqual(
        take(1_200_000, (cmd) => cmd.agent !== target),
        [],
      )
    const [regular] = take(refuse ? 1_200_500 : 1_200_000)
    assert.equal(regular.reason, 'every 20m')
    assert.equal(regular.round, 2)
    assert.deepEqual(regular.messages, [1])
    assert.equal(loop.delivered(regular, regular.at), true)
    assert.equal(loop.complete(regular), true)
    assert.deepEqual(take(1_205_000), [], 'the regular prompt already named message 1')
    assert.equal(loop.status().agents[target].wakes, 0)
  }
}

export async function checkDeferred(root) {
  const { TeamLoop } = await import(moduleUrl(root))
  const loop = start(TeamLoop)
  const take = (at) => loop.tick(at).filter((cmd) => cmd.agent === target)
  const [regular] = take(1_200_000)
  assert.ok(loop.delivered(regular, regular.at) && loop.complete(regular))
  mention(loop, 2, 1_206_000)
  assert.deepEqual(take(1_207_999), [])
  const [wake] = take(1_208_000)
  assert.equal(wake.reason, 'wake: message_board.mention')
  assert.equal(wake.round, 2)
  assert.deepEqual(wake.messages, [2])
  assert.equal(loop.deferred(wake), true)
  assert.equal(loop.status().agents[target].wakes, 0)
  mention(loop, 3, 1_211_000)
  const [retry] = take(1_213_000)
  assert.deepEqual(retry.messages, [2, 3])
  assert.equal(retry.round, 2)
  assert.equal(loop.delivered(retry, retry.at), true)
  assert.equal(loop.complete(retry), true)
  assert.equal(loop.status().agents[target].wakes, 1)
}

export async function checkLegionHistory(root) {
  const { TeamLoop } = await import(moduleUrl(root))
  const loop = start(TeamLoop)
  for (let id = 1; id <= 101; id++)
    loop.notice(target, { kind: 'channel', message: id, thread: id, from: members[0] }, id * 5000)
  const regular = loop.tick(1_200_000).find((cmd) => cmd.agent === target)
  assert.deepEqual(
    regular.messages,
    Array.from({ length: 100 }, (_, i) => i + 2),
  )
}
