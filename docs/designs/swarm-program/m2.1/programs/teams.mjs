// T · controlled membership and the live deliverable use different role capabilities.
// The mailbox owns content and cursor. peek creates a non-consuming, recipient-scoped receipt.
export function teams({ team, workspace: w, lead, members, initial, autoDelivery = true, live }) {
  const agents = new Map()
  const ids = live?.taskNames
  return {
    name: live ? 'executable-report-tool-team' : 'task-enabled-teams',
    changes: [team],
    failures: live ? 'fail' : 'handle',
    async setup(s) {
      for (const name of [lead, ...members]) {
        const profile = name === lead ? 'lead' : 'member'
        agents.set(name, await s.spawn({ name, profile, use: [team.forRole(profile)] }))
      }
      if (live) {
        await s.input(agents.get(lead), { actor: lead, members, goal: live.goal,
          tasks: ids.map((id, i) => ({ id, depends: i === 2 ? ids.slice(0, 2) : [] })),
          suggestedOwners: Object.fromEntries(ids.map((id, i) => [id, members[i]])) })
      } else {
        for (const [name, agent] of agents) await s.input(agent,
          initial?.[name] ?? { actor: name, goal: 'Build and verify the requested report tool.' })
      }
    },
    async onEvent(s, e) {
      if (['unknown', 'cancelled', 'refused'].includes(e.kind) ||
          (e.kind === 'failed' && (live || e.agent.name === lead || w.pending.has(e.agent.name)))) throw Error('Team delivery unconfirmed')
      if (e.kind === 'settled' || e.kind === 'failed') {
        const name = e.agent.name
        if (live && name === lead && w.delivered && w.deliveryTurn === e.turn.id) return s.finish(w.delivered)
        if (!live && name !== lead && w.approvedShutdown.has(name) && w.shutdownSettlements.get(name) === e.turn.id) {
          await s.stop(e.agent)
          w.retire(name)
        }
      }
      if (live && w.delivered) return
      if (!autoDelivery || !['changed', 'settled', 'failed'].includes(e.kind)) return
      for (const [name, agent] of agents) {
        if (!w.live.has(name) || !s.idle(agent)) continue
        const tasks = w.observe()
        const ready = live && (name === lead
          ? w.tasks.some(t => t.id === ids[2] && t.status === 'completed')
          : tasks.some(t => !t.blocked && t.status === 'pending' && (!t.owner || t.owner === name)))
        if (!ready && !w.hasUnread(name)) continue
        // A definite FULL may retry once. Each input gets a fresh request ID.
        for (let attempt = 0; attempt < 2; attempt++) {
          const { messages, through, receipt } = w.peek(name)
          const value = live ? { actor: name, tasks, messages, instruction: name === lead ? live.inspect : live.work }
            : { actor: name, boundary: 'idle', messages }
          try {
            await s.input(agent, value, { ifIdle: true, delivery: receipt,
              key: JSON.stringify([through, live ? tasks : null]) })
            break
          } catch (error) {
            if (error.code !== 'FULL' || attempt) throw error
          }
        }
      }
    }
  }
}
