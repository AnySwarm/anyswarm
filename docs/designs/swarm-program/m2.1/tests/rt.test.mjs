// Author contract only. A recorded offer proves neither admission nor model delivery.
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadReference } from './reference.mjs'
import { port, medium, event } from './port.mjs'
import { researchTrial, researchLive } from '../programs/research.mjs'
import { teams } from '../programs/teams.mjs'

const lead = 'editor', researchers = ['archive', 'directory']
const research = medium('research'), retrieval = medium('retrieval')
const question = 'When did the observatory open?'
const investigation = {
  question, research, researchers, authority: 'register', views: ['permit', 'notice'],
  instructions: { audit: 'Review the original paragraphs', findings: 'Inspect the findings' }
}
const changed = { kind: 'changed' }
const evidence = () => ({
  lead, allocations: {}, completed: [], discoveries: [], grants: [], calls: [],
  authorize(child, owner) { this.grants.push([child, owner]) }
})

test('R · missing sources alone can resume Lead, with a new key for later failures', async () => {
  const w = evidence(), s = port(), requiredSources = ['permit', 'notice']
  const program = researchLive({ ...investigation, workspace: w, requiredSources })
  await program.setup(s)
  assert.deepEqual(s.inputs[0].value.requiredSources, requiredSources)
  for (const source of requiredSources) {
    w.calls.push({ op: 'source', input: { source }, value: { status: 'failed' } })
    await program.onEvent(s, changed)
    assert.equal(s.inputs.at(-1).agent.name, lead)
    assert.equal(s.inputs.at(-1).value.event, investigation.instructions.findings)
  }
  assert.equal(s.inputs.length, 3)
  assert.notEqual(s.inputs[1].options.key, s.inputs[2].options.key)
  assert.deepEqual(s.finishes, [])
})

test('R · controlled retrieval can start every role and optionally leave the run open', async () => {
  const members = [lead, ...researchers, 'citation']
  for (const autoFinish of [true, false]) {
    const s = port(), w = evidence()
    const program = researchTrial({
      members, research, retrieval, workspace: w, question, autoFinish, initial: { [lead]: 'Rotate' }
    })
    await program.setup(s)
    assert.deepEqual(s.inputs.map(i => i.agent.name), members)
    assert.equal(s.inputs[0].value, 'Rotate')
    assert.ok(s.inputs.every(i => i.turn.initial))
    assert.deepEqual(w.grants, researchers.map(name => [name, lead]))
    assert.deepEqual(s.spawned.map(m => m.use), ['lead', 'researcher', 'researcher', 'citation']
      .map(role => [research.forRole(role), retrieval.only('retrieve')]))
    assert.equal(program.until, autoFinish ? 'initial-turns' : undefined)
    w.discoveries.push({ source: 'permit' })
    if (autoFinish) assert.deepEqual(program.result(), { findings: 1 })
  }
})

test('R · live assigns only unfinished sources and finishes the audited Lead turn', async () => {
  const s = port(), w = evidence()
  const program = researchLive({ ...investigation, workspace: w })
  await program.setup(s)
  assert.deepEqual(program.changes, [research])
  assert.deepEqual(s.inputs.map(i => i.agent.name), [lead])
  assert.deepEqual(s.spawned.map(m => m.use), ['lead', 'researcher', 'researcher', 'citation']
    .map(role => [research.forRole(role)]))
  assert.deepEqual(w.grants, researchers.map(name => [name, lead]))
  w.allocations = { permit: 'archive', notice: 'directory', old: 'archive' }
  w.completed.push('old')
  s.busy.add(s.spawned[2].agent.id)
  await program.onEvent(s, changed)
  assert.deepEqual(s.inputs.slice(1).map(i => [i.agent.name, i.value.assignedSources]), [['archive', ['permit']]])
  w.completed.push('permit')
  s.busy.clear()
  await program.onEvent(s, event('settled', s.inputs[1]))
  assert.deepEqual(s.inputs[2].value.assignedSources, ['notice'])
  w.completed.push('notice')
  w.discoveries.push({ source: 'notice' })
  await program.onEvent(s, changed)
  assert.equal(s.inputs[3].agent.name, lead)
  assert.equal(s.inputs[3].value.event, investigation.instructions.findings)
  s.busy.add(s.inputs[0].agent.id)
  w.report = [{ text: 'Opened in 1998' }]
  for (const version of [1, 2]) {
    w.draftVersion = version
    await program.onEvent(s, changed)
    assert.equal(s.inputs.at(-1).agent.name, 'citation')
    assert.deepEqual(s.inputs.at(-1).value.claims, w.report)
  }
  assert.notEqual(s.inputs[4].options.key, s.inputs[5].options.key)
  w.audited = { finalReport: [{ status: 'unverified' }, { status: 'corrected' }] }
  s.busy.clear()
  await program.onEvent(s, changed)
  const final = s.inputs.at(-1)
  assert.equal(final.agent.name, lead)
  assert.deepEqual(final.value, w.audited)
  w.final = { audit: w.audited, answer: 'Audited draft' }
  w.finalTurn = final.turn.id
  await program.onEvent(s, event('settled', s.inputs[0]))
  await program.onEvent(s, event('settled', s.inputs[5]))
  assert.deepEqual(s.finishes, [])
  await program.onEvent(s, event('settled', final))
  assert.deepEqual(s.finishes, [w.final])
})

const members = ['parser', 'reader', 'writer'], team = medium('team')
const live = { taskNames: ['parse', 'inspect', 'merge'], goal: 'Report', inspect: 'Verify', work: 'Build' }
const desk = () => ({
  live: new Set([lead, ...members]), tasks: [], pending: new Map(), approvedShutdown: new Set(), shutdownSettlements: new Map(),
  observe() { return this.tasks },
  hasUnread() { return false },
  peek() { return { messages: [], through: 0 } },
  retire(name) { this.live.delete(name) }
})

for (const variant of [undefined, live]) {
  test('T · ' + (variant ? 'live' : 'controlled') + ' FULL leaves private mail available for retry', async () => {
    const w = desk(), s = port()
    const program = teams({ team, workspace: w, lead, members, live: variant })
    await program.setup(s)
    assert.deepEqual(s.inputs.map(i => i.agent.name), variant ? [lead] : [lead, ...members])
    assert.deepEqual(s.spawned.map(m => m.use), ['lead', 'member', 'member', 'member']
      .map(role => [team.forRole(role)]))
    const before = s.inputs.length, writer = s.spawned.at(-1).agent
    const messages = [{ from: 'reader', body: 'private-marker' }]
    const receipt = { recipient: 'writer', through: 1 }
    w.hasUnread = name => name === 'writer'
    w.peek = name => {
      assert.equal(name, 'writer')
      return { messages, through: 1, receipt }
    }
    w.drain = () => assert.fail('premature mailbox consumption')
    s.busy.add(writer.id)
    await program.onEvent(s, changed)
    assert.equal(s.inputs.length, before)
    s.busy.clear()
    const input = s.input, attempts = []
    s.input = async (agent, value, options) => {
      attempts.push({ agent, value, options })
      if (attempts.length === 1) throw Object.assign(new Error('queue full'), { code: 'FULL' })
      return input.call(s, agent, value, options)
    }
    await program.onEvent(s, changed)
    assert.deepEqual(s.alarms, [])
    assert.equal(attempts.length, 2)
    assert.deepEqual(attempts[0], attempts[1])
    assert.equal(s.inputs.length, before + 1)
    const retry = s.inputs.at(-1)
    assert.equal(retry.agent, writer)
    assert.deepEqual(retry.value.messages, messages)
    assert.equal(retry.options.delivery, receipt)
    assert.equal(retry.options.ifIdle, true)
    assert.ok(!s.inputs.slice(0, before).some(i => JSON.stringify(i.value).includes('private-marker')))
  })
}

test('T · repeated FULL fails after one retry, ambiguous admission is never retried', async () => {
  for (const code of ['FULL', 'UNKNOWN']) {
    const w = desk(), s = port()
    const program = teams({ team, workspace: w, lead, members })
    await program.setup(s)
    w.hasUnread = name => name === 'writer'
    w.peek = () => ({ through: 1, messages: [{ body: 'private' }], receipt: { recipient: 'writer' } })
    let attempts = 0
    s.input = async () => { attempts++; throw Object.assign(new Error(code), { code }) }
    await assert.rejects(program.onEvent(s, changed), { code })
    assert.equal(attempts, code === 'FULL' ? 2 : 1)
    assert.deepEqual(s.alarms, [])
  }
})

test('T · controlled retirement requires approval, the response turn and confirmed stop', async () => {
  const w = desk(), s = port()
  const program = teams({ team, workspace: w, lead, members, autoDelivery: false })
  await program.setup(s)
  const reader = s.inputs[2]
  await program.onEvent(s, event('settled', reader))
  assert.deepEqual(s.stops, [])
  await s.input(reader.agent, 'Accept shutdown')
  const approval = s.inputs.at(-1)
  w.approvedShutdown.add('reader')
  w.shutdownSettlements.set('reader', approval.turn.id)
  await program.onEvent(s, event('settled', reader))
  assert.deepEqual(s.stops, [])
  const stopped = Promise.withResolvers()
  s.stop = async agent => { assert.equal(agent, reader.agent); await stopped.promise }
  const retiring = program.onEvent(s, event('settled', approval))
  assert.ok(w.live.has('reader'))
  stopped.resolve()
  await retiring
  assert.ok(!w.live.has('reader'))
  assert.deepEqual(s.finishes, [])
})

test('T · live only offers ready owned work and finishes after the delivering Lead turn', async () => {
  const w = desk(), s = port()
  const program = teams({ team, workspace: w, lead, members, live })
  await program.setup(s)
  const initial = s.inputs[0]
  assert.deepEqual(initial.value.tasks[2], { id: 'merge', depends: ['parse', 'inspect'] })
  assert.deepEqual(initial.value.suggestedOwners, { parse: 'parser', inspect: 'reader', merge: 'writer' })
  w.tasks = initial.value.tasks.map((t, i) => ({ ...t, blocked: i === 2, owner: members[i], status: 'pending' }))
  await program.onEvent(s, changed)
  assert.deepEqual(s.inputs.slice(1).map(i => i.agent.name), ['parser', 'reader'])
  w.tasks[0].status = w.tasks[1].status = 'completed'
  w.tasks[2].blocked = false
  await program.onEvent(s, changed)
  assert.equal(s.inputs[3].agent.name, 'writer')
  w.tasks[2].status = 'completed'
  await program.onEvent(s, changed)
  const delivery = s.inputs[4]
  assert.equal(delivery.agent.name, lead)
  assert.equal(delivery.value.instruction, live.inspect)
  w.delivered = { summary: 'Built', artifact: { source: 'report.mjs' } }
  w.deliveryTurn = delivery.turn.id
  await program.onEvent(s, event('settled', initial))
  await program.onEvent(s, changed)
  assert.equal(s.inputs.length, 5)
  assert.deepEqual(s.finishes, [])
  await program.onEvent(s, event('settled', delivery))
  assert.deepEqual(s.finishes, [w.delivered])
})

const root = process.env.M21_REFERENCE_ROOT
test('R · optional #415 role grants, corrected and unsupported claims', { skip: !root }, async () => {
  const { ResearchWorkspace } = await loadReference('research/workspace.ts')
  const w = new ResearchWorkspace({ lead, question, documents: {
    permit: ['Opened in 1998'], notice: ['Opened in 2001']
  } })
  const s = port(), program = researchLive({ ...investigation, workspace: w })
  await program.setup(s)
  const assign = child => w.call(lead, 'assign', { child, document: 'permit' })
  for (const child of ['citation', lead, { id: 'archive' }, 'unknown']) {
    assert.equal(assign(child).code, 'INVALID_RECIPIENT')
    assert.deepEqual(w.allocations, {})
  }
  assert.equal(assign('archive').status, 'assigned')
  assert.equal(w.call('directory', 'source', { source: 'permit' }).code, 'INVALID_RECIPIENT')
  const claims = ['Opened in 1998', 'Opened in 2003'].map(text => ({ text, citation: { source: 'notice', paragraph: 0 } }))
  w.call(lead, 'submit', { claims })
  assert.equal(w.call(lead, 'audit', { claims }).status, 'rejected')
  assert.deepEqual(w.call('citation', 'audit', { claims }).finalReport.map(x => x.status), ['corrected', 'unverified'])
  assert.equal(w.call(lead, 'finish', { answer: 'Everything checked' }).code, 'AUDIT_MISMATCH')
  assert.equal(w.call(lead, 'finish', {}).status, 'complete')
  assert.match(w.final.answer, /unverified/)
  w.call(lead, 'submit', { claims })
  assert.equal(w.call(lead, 'finish', {}).code, 'UNVERIFIED')
  // The later #415 revision introduced required-source declarations at submission.
  if ('draftVersion' in w) {
    const requiredSources = ['permit', 'notice']
    const r = new ResearchWorkspace({ lead, question, requiredSources,
      documents: { permit: ['Opened in 1998'], notice: ['Opened in 2001'] }, unavailableSources: ['notice'] })
    r.authorize('archive', lead)
    for (const document of requiredSources) r.call(lead, 'assign', { child: 'archive', document })
    assert.equal(r.call('archive', 'source', { source: 'notice' }).status, 'failed')
    r.call('archive', 'publish', { source: 'permit', finding: 'Opened in 1998' })
    assert.deepEqual(r.call(lead, 'findings', {}).unavailable, ['notice'])
    r.call(lead, 'submit', { claims })
    r.call('citation', 'audit', { claims })
    assert.equal(r.call(lead, 'finish', {}).code, 'MISSING_EVIDENCE')
    r.call(lead, 'submit', { claims, missingSources: ['notice'] })
    assert.equal(r.draftVersion, 2)
    assert.equal(r.call(lead, 'finish', {}).code, 'UNVERIFIED')
    r.call('citation', 'audit', { claims })
    assert.equal(r.call(lead, 'finish', {}).status, 'complete')
    assert.deepEqual(r.final.missing, ['notice'])
    assert.equal(r.final.status, 'uncertain')
  }
})

test('T · optional #415 graph retains blocked ownership and directs private mail', { skip: !root }, async () => {
  const { TeamWorkspace } = await loadReference('teams/workspace.ts')
  const w = new TeamWorkspace({ lead, members })
  const s = port(), program = teams({ team, workspace: w, lead, members, live })
  await program.setup(s)
  for (const task of s.inputs[0].value.tasks) w.call(lead, 'create', { task })
  const task = 'merge'
  assert.equal(w.call('reader', 'assign', { task, actor: 'reader' }).code, 'DENIED')
  assert.equal(w.call(lead, 'assign', { task, actor: 'writer' }).blocked, true)
  assert.equal(w.call('writer', 'claim', { task }).code, 'BLOCKED')
  for (const id of ['parse', 'inspect']) {
    w.call('parser', 'claim', { task: id })
    w.call('parser', 'complete', { task: id })
  }
  assert.equal(w.call('reader', 'claim', { task }).code, 'OWNED')
  assert.equal(w.call('writer', 'claim', { task }).status, 'claimed')
  w.call('reader', 'send', { target: 'writer', body: 'private' })
  assert.equal(w.hasUnread('writer'), true)
  assert.equal(w.hasUnread(lead), false)
  assert.equal(w.consumed.get('writer'), 0)
  // Later #415 mailbox primitive. Client-side evidence is still an integration gate.
  if ('reserve' in w) {
    const first = w.reserve('writer', 'before-full')
    w.refused('writer', 'before-full')
    assert.ok(w.hasUnread('writer'))
    assert.deepEqual(w.reserve('writer', 'new-attempt'), first)
    const turn = { kind: 'activation', run: 'trial', generation: 1, id: 'mail' }
    w.admitted('writer', 'new-attempt', turn)
    w.call('reader', 'send', { target: 'writer', body: 'later' })
    assert.deepEqual(w.call('writer', 'checkpoint', {}).messages, [])
    assert.throws(() => w.resolveDelivery('writer', { ...turn, generation: 2 }, 'settled'))
    assert.equal(w.consumed.get('writer'), 0)
    assert.equal(w.pending.get('writer').status, 'unknown')
    assert.deepEqual(w.resolveDelivery('writer', turn, 'settled'), first)
    assert.equal(w.consumed.get('writer'), 1)
    assert.ok(w.hasUnread('writer'))
  }
})

test('T · an approved controlled shutdown is honored even if the same turn then fails', async () => {
  const w = desk(), s = port()
  const program = teams({ team, workspace: w, lead, members })
  await program.setup(s)
  const reader = s.inputs.find(i => i.agent.name === 'reader')
  w.approvedShutdown.add('reader')
  w.shutdownSettlements.set('reader', reader.turn.id)
  await program.onEvent(s, event('failed', reader))
  assert.deepEqual(s.stops, [reader.agent])
  assert.equal(w.live.has('reader'), false)
})
