// Call recorder for design examples. No executor, automatic events, queue, scheduling or state store.
// Tests supply the events and any refusals. An input here is only a request, never evidence of delivery.
export function port() {
  const spawned = [], inputs = [], stops = [], finishes = [], alarms = []
  const busy = new Set()
  return {
    spawned, inputs, stops, finishes, alarms, busy,
    async spawn(spec) {
      const agent = { id: 'a' + spawned.length, name: spec.name }
      spawned.push({ agent, ...spec })
      if ('prompt' in spec) await this.input(agent, spec.prompt, { initial: true })
      return agent
    },
    async input(agent, value, options = {}) {
      if (options.ifIdle && busy.has(agent.id)) return null
      const turn = { id: 't' + inputs.length, initial: !!options.initial }
      inputs.push({ agent, turn, value, options })
      return turn
    },
    idle(agent) { return !busy.has(agent.id) },
    async stop(agent) { stops.push(agent) },
    async finish(value) { finishes.push(value) },
    after(ms) { alarms.push(ms) }
  }
}
export const medium = name => ({ name, forRole: role => ({ name, role }), only: (...ops) => ({ name, ops }) })
export const event = (kind, input, at = 0) => ({ kind, turn: input.turn, agent: input.agent, at })
