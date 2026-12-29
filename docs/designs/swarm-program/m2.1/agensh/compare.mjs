// Run against the three materialized, compiled trees. No remote calls, model or Docker.
// Real runAgenshLive, Host, Session, Program, routing wrappers, SQLite and history
// bootstrap. Substitute only external accounts, ingress, model route, final archive,
// the lease provider and Codex client. One test process, sequential fixture scopes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { checkExpiredNotice } from '../review/history.mjs'

const root = resolve(process.argv[2])
const dist = (side) => join(root, side, 'dist')
const load = (side, path) => import(pathToFileURL(join(dist(side), path + '.js')).href)
const author = 'examples/swarm-program/expressiveness/reference/agensh/'
const adapter = 'benchmarks/fidelity/candidate/agensh/'

// This process sees only the first native input line and the lease project.
// In particular, it cannot recover the first message from inline input at 33.
const client = `
const fs = require('node:fs')
const input = require('node:readline').createInterface({input:process.stdin})
input.once('line', line => {
  const {prompt,activation,tools} = JSON.parse(line)
  const file = prompt.match(/Full group history: ([^;]+)/)?.[1]
  const rows = file ? fs.readFileSync(file,'utf8').trim().split('\\n').map(x=>JSON.parse(x).id) : []
  const mode = file && (fs.statSync(file).mode & 511)
  const inline = prompt.split('\\n').filter(x => /^post-\\d+$/.test(x)).map(x=>x.slice(5))
  fs.writeSync(1,JSON.stringify({rows,inline,mode,id:activation.id,tools:tools.length}))
  process.exit(0)
})
`

async function experiment(side, count, fault = false) {
  const { runAgenshLive } = await load(side, adapter + 'live')
  const { AgenshSystem } = await load(side, author + 'system')
  const { EventInbox } = await load(side, author + 'delivery')
  const { localProvider } = await load(side, 'src/adapters/index')
  const directory = await mkdtemp(join(tmpdir(), 'swarm-session-'))
  const original = AgenshSystem.prototype.open
  const account = { username: 'worker1', slot: 'worker1', generation: 1 }
  const inbox = new EventInbox(':memory:')
  const frames = [],
    issued = [],
    revoked = [],
    beforeConfirmation = [],
    errors = []
  let notices, finalStates, injected, shown
  AgenshSystem.prototype.open = async function () {
    this.options.identities.current = () => account
    this.options.identities.retire = async () => {
      account.retired = true
    }
    this.policy.ended = () => false // Skip the external Mattermost nudge.
    this.generations.set(account.username, account)
    this.inboxes.set(account.username, inbox)
    notices = this.notices
    const close = this.close.bind(this)
    this.close = async (retire) => {
      finalStates = inbox.states().map((e) => e.state)
      shown = notices.state(account.username, 'urgent')
      await close(retire)
    }
    return this
  }
  const route = {
    signal: new AbortController().signal,
    baseUrl: 'http://127.0.0.1:1',
    start: () => Date.now(),
    seal() {},
    issue(_, id) {
      issued.push(id)
      return 'fixture-only-' + id
    },
    revoke: (id) => revoked.push(id),
  }
  const environment = {
    provider: localProvider(),
    stop: async () => 'stopped',
    async execute(lease, command, io) {
      const n = frames.length
      if (n === 1) {
        await new Promise((resolve) => setImmediate(resolve)) // admission can return while the native client is paused
        beforeConfirmation.push(...inbox.states().map((e) => e.state))
        if (fault) {
          injected = true
          return 'failed'
        }
      }
      try {
        // The task image uses /usr/bin/node. Run that same bootstrap with the local node binary.
        const out = execFileSync(process.execPath, command.args, {
          input: io.input + '\n',
          cwd: directory,
          encoding: 'utf8',
          timeout: 4000,
        })
        frames.push(JSON.parse(out))
        const emit = (frame) => io.onLine(JSON.stringify(frame))
        await emit({ type: 'session', backend: 'codex', sessionId: lease.resourceKey, resumed: n > 0 })
        if (n === 0)
          for (let i = 1; i <= count; i++) inbox.push({ id: String(i), kind: 'post', text: 'post-' + i })
        if (n === 1) {
          inbox.push({ id: 'next', kind: 'post', text: 'post-99' })
          notices.enqueue(account.username, { kind: 'direct-message', id: 'urgent', text: 'notice-witness' })
          const reply = await emit({ type: 'call', id: 'query', name: 'board_read', arguments: {} })
          assert.ok(reply.includes('notice-witness'))
          await emit({ type: 'event', name: 'agensh.reply.emitted', data: { call: 'query' } })
        }
        await emit({ type: 'final', text: 'done' })
        return 'settled'
      } catch (e) {
        errors.push(String(e))
        throw e
      }
    },
  }
  try {
    const result = await runAgenshLive({
      directory,
      environment,
      route,
      services: { organization: 'team', gitea: 'local', mattermost: 'local' },
      seats: 1,
      durationMs: 1500,
      tickMs: 10,
      task: { id: 'probe', brief: 'exercise group delivery' },
      model: 'controlled',
      effort: 'medium',
      traffic: 'controlled',
      command: { command: process.execPath, args: ['-e', client] },
      freeze: async () => ({ head: 'fixture' }),
    })
    assert.deepEqual(errors, [])
    return {
      frames,
      issued,
      revoked,
      finalStates,
      beforeConfirmation,
      shown,
      injected,
      errors: result.errors,
      outcome: result.report.outcome,
      resources: result.report.resources,
    }
  } finally {
    AgenshSystem.prototype.open = original
    await rm(directory, { recursive: true, force: true })
  }
}

test('same 12 tools, aliases, schemas, target and access sets', async () => {
  const table = async (side) => (await load(side, author + 'system')).AgenshSystem.prototype.tools()
  const before = await table('before'),
    after = await table('after')
  assert.equal(before.length, 12)
  assert.deepEqual(await table('direct'), before)
  assert.deepEqual(after, before)
  const { context, messages } = await load('after', author + 'tools')
  assert.deepEqual(
    [...context.grants[0].ops].sort(),
    ['publish', 'read', 'snapshot', 'history', 'render', 'grep', 'unfold', 'retire'].sort(),
  )
  assert.deepEqual([...messages.grants[0].ops].sort(), ['send', 'directory', 'inbox', 'post'].sort())
})
test('identical setup, literal substitution and both clocks, no service launch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agensh-input-'))
  try {
    await mkdir(join(dir, 'prompts'))
    for (const file of [
      'prompts/agents.md',
      'briefs.md',
      'benchmark_brief.txt',
      'prompts/kickoff.txt',
      'task_brief.txt',
    ])
      await writeFile(join(dir, file), file + ' ${TASK}')
    for (const traffic of ['model', 'controlled']) {
      const options = { traffic, promptDirectory: dir, templateDirectory: dir }
      const plans = []
      for (const side of ['before', 'direct', 'after']) {
        const config = await (await load(side, adapter + 'launch')).configure(options)
        assert.equal(config.brief, 'task_brief.txt jgm__pandoc.5caad90')
        const timing = (await load(side, adapter + 'live')).agenshTiming(config)
        assert.equal(timing.duration, traffic === 'model' ? 1_800_000 : 3_600_000)
        assert.equal(timing.seats, 4)
        plans.push(config)
      }
      assert.deepEqual(plans[0], plans[1])
      assert.deepEqual(plans[0], plans[2])
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
test('old notice lease cannot commit the new claim', async () => {
  assert.equal((await checkExpiredNotice(dist('before'))).deliveries, 1)
  assert.deepEqual(await checkExpiredNotice(dist('direct')), { active: true, deliveries: 0, state: 'leased' })
  assert.deepEqual(await checkExpiredNotice(dist('after')), { active: true, deliveries: 0, state: 'leased' })
})
for (const side of ['before', 'direct', 'after'])
  for (const n of [32, 33])
    test(side + ' · ' + n + ' posts', async (t) => {
      const r = await experiment(side, n)
      t.diagnostic(
        JSON.stringify({
          inputs: r.frames.length,
          issued: r.issued.length,
          revoked: r.revoked.length,
          sent: r.finalStates.filter((x) => x === 'sent').length,
          shown: r.shown,
          outcome: r.outcome,
        }),
      )
      if (side === 'before' && n === 33) {
        assert.equal(r.frames.length, 1)
        assert.equal(r.issued.length, 2)
        assert.equal(r.revoked.length, 1)
        assert.equal(r.finalStates.filter((x) => x === 'sent').length, n)
        assert.notEqual(r.outcome, 'completed')
        return
      }
      assert.equal(r.outcome, 'completed')
      assert.deepEqual(r.errors, [])
      assert.equal(r.resources, 'released')
      assert.equal(r.frames.length, 3)
      assert.deepEqual(r.revoked, r.issued)
      assert.deepEqual(
        r.frames.map((x) => x.id),
        r.issued,
      )
      assert.ok(r.frames.every((x) => x.tools === 12))
      assert.deepEqual(
        r.frames[1].inline,
        Array.from({ length: 32 }, (_, i) => String(i + n - 31)),
      )
      assert.deepEqual(r.frames[1].rows, n === 33 ? Array.from({ length: n }, (_, i) => String(i + 1)) : [])
      if (n === 33) assert.equal(r.frames[1].mode, 0o600)
      assert.deepEqual(r.frames[2].inline, ['99'])
      assert.deepEqual(r.frames[2].rows, [])
      assert.equal(r.shown, 'shown')
      assert.deepEqual(r.finalStates, Array(n + 1).fill('sent'))
      assert.equal(r.beforeConfirmation.filter((x) => x === 'sent').length, side === 'before' ? n : 0)
    })
for (const side of ['direct', 'after'])
  test(side + ' · failed launch preserves the batch and revokes the ticket', async () => {
    const r = await experiment(side, 33, true)
    assert.equal(r.injected, true)
    assert.ok(r.errors.includes('Unresolved recipient delivery'))
    assert.deepEqual(r.revoked, r.issued)
    assert.equal(r.frames.length, 1)
    assert.deepEqual(r.finalStates, Array(33).fill('unknown'))
    assert.equal(r.resources, 'released')
  })
