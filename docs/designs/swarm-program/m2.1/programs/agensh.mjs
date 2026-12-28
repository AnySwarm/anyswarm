// A · controlled collaboration is independent of the autonomous seat policy.
export function collaboration({ members, context }) {
  return {
    name: 'agensh-collaboration',
    async setup(s) {
      for (const { name, profile, input } of members) {
        await s.spawn({ name, profile, use: [context], prompt: input })
      }
    }
  }
}

// The domain owns the shared clock, account registry, history, inbox, notices and frozen Git head.
export function agensh({ initial, clock, now, context, media = [], inbox, retired, replace,
  freeze, revoke, archive, register, tick, settled, staggerMs, tickMs = 1000, retryFull = false }) {
  if (!initial.length || initial.length > 4 || new Set(initial.map(x => x.slot)).size !== initial.length)
    throw Error('Expected one to four distinct slots')
  const seats = new Map()
  async function join(s, identity, due) {
    const member = await s.spawn({ name: identity.account, profile: identity.profile, use: [context, ...media] })
    await register(member, identity)
    seats.set(identity.slot, { member, identity, due, startedAt: undefined, lastEnd: now(), failed: false })
  }
  async function retire(s, seat) {
    await s.stop(seat.member)
    await revoke(seat.identity)
    seats.delete(seat.identity.slot)
  }
  return {
    name: 'agensh-autonomous', tickMs, failures: 'handle',
    async setup(s) {
      const times = staggerMs === undefined ? clock.kickoffTimes(initial.length) :
        initial.map((_, i) => clock.started + i * staggerMs)
      for (const [i, identity] of initial.entries()) await join(s, identity, times[i])
    },
    async onEvent(s, e) {
      const at = now()
      if (at >= clock.end) {
        const frozen = await freeze(clock.end)
        for (const seat of [...seats.values()]) await retire(s, seat)
        await archive(frozen)
        return s.finish({ deadline: clock.end, frozen })
      }
      if (e.turn) {
        const seat = [...seats.values()].find(x => x.member.id === e.agent.id)
        if (!seat || seat.turn?.id !== e.turn.id) return
        if (e.kind === 'accepted') {
          seat.startedAt ??= e.at
          return
        }
        if (e.kind === 'unknown' || e.kind === 'cancelled') {
          await settled?.(seat.identity, true)
          throw Error('Unconfirmed Agensh turn')
        }
        seat.turn = undefined
        if (!['settled', 'failed', 'refused'].includes(e.kind)) throw Error('Unknown disposition')
        seat.failed = e.kind !== 'settled'
        seat.lastEnd = e.at
        const id = seat.identity
        await settled?.(id, seat.failed)
        if (await retired(id)) {
          await retire(s, seat)
          const next = await replace(id, 'retire-' + id.generation, now())
          if (next) {
            if (next.slot !== id.slot || next.generation <= id.generation || next.account === id.account ||
                !Number.isSafeInteger(next.admittedAt) || !clock.canAdmit(next.admittedAt)) throw Error('Invalid successor')
            if (now() < clock.end) await join(s, next, now())
            else await revoke(next)
          }
        }
      }
      if (e.kind !== 'open' && e.kind !== 'tick' && e.kind !== 'settled' && e.kind !== 'failed') return
      for (const seat of seats.values()) {
        const { member, identity } = seat
        if (seat.turn || seat.failed || !s.idle(member) || now() < seat.due || now() >= clock.end) continue
        try {
          if (seat.startedAt === undefined) seat.turn = await s.input(member, identity.kickoff)
          else {
            const item = await inbox.peek(identity)
            if (item && now() < clock.end) seat.turn = await s.input(member, item.value, { delivery: item.receipt })
          }
        } catch (error) {
          if (error.code !== 'FULL' || !retryFull) throw error // next clock tick retries an unconsumed input
        }
      }
      await tick?.([...seats.values()].map(x => ({ ...x, busy: !!x.turn || !s.idle(x.member) })), now())
    }
  }
}
