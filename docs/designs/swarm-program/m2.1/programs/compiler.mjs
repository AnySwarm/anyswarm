// G · no messaging. A seat can move to generation 2 before its peers finish generation 1.
export function compiler({ names = ['alpha', 'beta', 'gamma'], generations = 2, remote, prepare,
  prompt = 'Read TEAM.md and build the integer expression compiler. Choose your own unfinished task.' }) {
  if (!Number.isSafeInteger(generations) || generations < 1 || !names.length) throw Error('Invalid topology')
  const seats = new Map()
  async function join(s, name, generation) {
    const member = await s.spawn({ name: name + '-generation-' + generation, profile: 'peer' })
    await prepare?.(name, generation, member)
    const turn = await s.input(member, prompt + '\nThe shared Git remote is ' + remote +
      '. If this workspace has no clone, clone the remote into a fresh project directory first. This is generation ' +
      generation + '.')
    seats.set(turn.id, { name, generation, member })
  }
  return {
    name: 'git-compiler',
    async setup(s) {
      for (const name of names) await join(s, name, 1)
    },
    async onEvent(s, e) {
      if (e.kind !== 'settled') return
      const seat = seats.get(e.turn.id)
      if (!seat || seat.member.id !== e.agent.id) throw Error('Unexpected compiler turn')
      await s.stop(seat.member)
      seats.delete(e.turn.id)
      if (seat.generation < generations) await join(s, seat.name, seat.generation + 1)
      if (!seats.size) await s.finish({ seats: names.length, generations })
    }
  }
}
