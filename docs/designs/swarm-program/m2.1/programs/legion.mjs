// L · TeamLoop owns rounds, notification coalescing, budgets, resume and final.
// Supply the same clock for Board.notice, tick and client acceptance.
export function legion({ names, board, git, loop, prompts, now, tickMs = 1000 }) {
  const peers = new Map(), pending = new Map()
  const use = git ? [board, git] : [board]
  async function advance(s, at, reconcile) {
    for (const cmd of loop.tick(at, reconcile)) {
      const agent = peers.get(cmd.agent)
      if (cmd.kind === 'stop') {
        await s.stop(agent)
        continue
      }
      const prompt = cmd.phase === 'final' ? prompts.final : cmd.phase === 'resume' ? prompts.recovery :
        cmd.reason === 'start' ? prompts.first : prompts.ordinary
      try {
        const turn = await s.input(agent, { name: cmd.agent, phase: cmd.phase, round: cmd.round,
          reason: cmd.reason, messages: cmd.messages, prompt })
        pending.set(turn.id, cmd)
      } catch (error) {
        if (error.code !== 'FULL') throw error
        loop.deferred(cmd) // Requires full policy rollback, including notices, see L11.
      }
    }
    if (loop.status().state === 'done') await s.finish(loop.status())
  }
  return {
    name: 'legion-team4', tickMs,
    failures: 'handle',
    async setup(s) {
      for (const name of names) peers.set(name, await s.spawn({ name, profile: 'peer', use }))
      await advance(s, now(), false)
    },
    async onEvent(s, e) {
      if (e.kind === 'tick') return advance(s, e.at, true)
      if (!e.turn) return
      const cmd = pending.get(e.turn.id)
      if (!cmd) return // previously closed turn
      if (peers.get(cmd.agent).id !== e.agent.id) throw Error('Unmatched Legion turn')
      if (e.kind === 'accepted') {
        if (!loop.delivered(cmd, e.at)) throw Error('Unmatched acceptance')
        return
      }
      if (e.kind === 'refused') loop.deferred(cmd)
      else if (e.kind === 'settled') {
        if (!loop.complete(cmd)) throw Error('Missing worker acceptance')
      } else if (e.kind === 'failed' || e.kind === 'cancelled') loop.state(cmd.agent, 'stuck', e.at)
      else throw Error('Unconfirmed Legion turn')
      pending.delete(e.turn.id)
    }
  }
}
