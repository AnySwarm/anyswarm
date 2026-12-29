// Node 24. Pass the root containing compiled .js siblings at the original relative paths.
// Services, Host and native transport are local doubles. Board, inbox, composition,
// autonomous policy, group staging and notice routing use the checkout's own code.
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

export async function checkHistory(root, count = 33) {
  const from = (name) =>
    import(
      pathToFileURL(join(root, 'examples/swarm-program/expressiveness/reference/agensh', name + '.js')).href
    )
  const { AgenshSystem } = await from('system')
  const { RunClock } = await from('control')
  const { EventInbox } = await from('delivery')
  const directory = await mkdtemp(join(tmpdir(), 'agensh-composition-'))
  const id = { slot: 'w', username: 'worker1', generation: 1 }
  const clock = new RunClock(0, 2000000)
  const system = new AgenshSystem({
    directory,
    brief: 'task',
    slots: ['w'],
    now: () => 6000,
    identities: { current: () => id, config: { gitea: 'test', mattermost: 'test' }, clock },
  })
  const account = id.username,
    inbox = new EventInbox(':memory:')
  const member = { id: 'ag1', kind: 'agent', run: 'r', generation: 1 }
  const ref = (i) => ({ id: 't' + i, run: 'r', generation: 1, kind: 'activation' })
  const revoked = [],
    frames = [],
    prompts = []
  let calls = 0
  const route = {
    revoke(key) {
      revoked.push(key)
    },
  }
  const base = {
    async execute(lease, command, io) {
      calls++
      const envelope = JSON.parse(io.input)
      const frame = envelope.files ? JSON.parse(envelope.input) : envelope
      const ids = (envelope.files ?? []).flatMap((file) =>
        file.body
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line).id),
      )
      const call = 'reply-' + calls
      const reply = await io.onLine(
        JSON.stringify({ type: 'call', id: call, name: 'board_snapshot', arguments: {} }),
      )
      await io.onLine(JSON.stringify({ type: 'event', name: 'agensh.reply.emitted', data: { call } }))
      frames.push({
        agent: frame.self.id,
        activation: frame.activation.id,
        ids,
        reference: envelope.files?.[0]?.reference,
        notice: !!reply?.includes('notice-only'),
      })
    },
  }
  // The two fields consumed above and below must still describe the same invocation.
  // This probe mirrors the live.ts route observer. It does not send a provider request.
  const environment = system.environment({
    async execute(lease, command, io) {
      const input = JSON.parse(io.input)
      try {
        return await base.execute(lease, command, io)
      } finally {
        route.revoke(input.activation.id)
      }
    },
  })
  const invoke = (i) =>
    environment.execute(
      { resourceKey: 'r' },
      { command: 'test' },
      {
        input: JSON.stringify({
          type: 'start',
          self: member,
          activation: ref(i),
          prompt: prompts[i - 1] ?? 'later',
        }),
        async onLine(line) {
          const frame = JSON.parse(line)
          if (frame.type === 'call')
            return JSON.stringify({ type: 'result', id: frame.id, ok: true, value: { value: 1 } })
        },
      },
    )
  const sentinel = Error('end of scripted watch')
  const controller = {
    mount: async () => ({}),
    spawn: async () => member,
    bind: async () => {},
    signal: new AbortController().signal,
    snapshot: async () => ({ cursor: 'start' }),
    activate: async (_member, prompt) => ref(prompts.push(prompt)),
    async *watch() {
      await invoke(1)
      for (let i = 1; i <= count; i++) inbox.push({ id: String(i), kind: 'post', text: 'post-' + i })
      yield { kind: 'activation.settled', subject: ref(1), data: { dispatch: 'accepted' } }
      throw sentinel
    },
  }
  try {
    system.generations.set(account, id)
    system.inboxes.set(account, inbox)
    const { program } = system.program()
    await program.setup(controller, null)
    try {
      await program.controller(controller, null)
    } catch (error) {
      if (error !== sentinel) throw error
    }
    if (prompts.length !== 2) throw Error('Expected kickoff and one group turn')
    system.notices.enqueue(account, { id: 'n', kind: 'direct-message', text: 'notice-only' })
    let error = null
    try {
      await invoke(2)
    } catch (e) {
      error = String(e)
    }
    const states = inbox.states()
    return {
      count,
      calls,
      states,
      sent: states.filter((x) => x.state === 'sent').length,
      error,
      revoked,
      frames,
      notice: system.notices.state(account, 'n'),
      prompt: prompts[1],
    }
  } finally {
    try {
      await system.close()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
}

// A positive emission associated with an expired lease must not acknowledge its successor.
export async function checkExpiredNotice(root) {
  const { NoticeBroker, noticeEnvironment } = await import(
    pathToFileURL(join(root, 'examples/swarm-program/expressiveness/reference/agensh/notices.js')).href
  )
  let clock = 0,
    active = false,
    deliveries = 0
  const broker = new NoticeBroker(':memory:', () => clock, 1000)
  try {
    broker.enqueue('p', { kind: 'direct-message', id: 'dm', text: 'message' })
    const env = noticeEnvironment(
      {
        async execute(_lease, _command, io) {
          await io.onLine(JSON.stringify({ type: 'call', id: 'old' }))
          clock = 1001
          active = broker.claim('p')?.notices.length === 1
          await io.onLine(
            JSON.stringify({ type: 'event', name: 'agensh.reply.emitted', data: { call: 'old' } }),
          )
        },
      },
      broker,
      () => 'p',
      {
        delivered() {
          deliveries++
        },
      },
    )
    await env.execute(
      { resourceKey: 'r' },
      {},
      {
        input: '{}',
        async onLine(line) {
          if (JSON.parse(line).type === 'call')
            return JSON.stringify({ type: 'result', id: 'old', ok: true, value: 'ok' })
        },
      },
    )
    return { active, deliveries, state: broker.state('p', 'dm') }
  } finally {
    broker.close()
  }
}
