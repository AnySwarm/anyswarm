// R · keep the controlled retrieval variant separate from the four-seat live policy.
export function researchTrial({ members, workspace: w, research, retrieval, question, initial, autoFinish = true }) {
  return {
    name: 'public-research-reference',
    ...(autoFinish && { until: 'initial-turns', result: () => ({ findings: w.discoveries.length }) }),
    async setup(s) {
      for (const name of members) {
        const profile = name === w.lead ? 'lead' : name === 'citation' ? 'citation' : 'researcher'
        if (profile === 'researcher') w.authorize(name, w.lead)
        const use = [research.forRole(profile)]
        if (retrieval) use.push(retrieval.only('retrieve'))
        await s.spawn({ name, profile, use, prompt: initial?.[name] ?? { actor: name, question } })
      }
    }
  }
}

export function researchLive({ workspace: w, research, researchers, question, views, authority, instructions, requiredSources = [] }) {
  const agents = new Map(), lead = w.lead
  return {
    name: 'multisource-research-with-independent-citations',
    changes: [research],
    async setup(s) {
      for (const name of [lead, ...researchers, 'citation']) {
        const profile = name === lead ? 'lead' : name === 'citation' ? 'citation' : 'researcher'
        if (profile === 'researcher') w.authorize(name, lead)
        agents.set(name, await s.spawn({ name, profile, use: [research.forRole(profile)] }))
      }
      await s.input(agents.get(lead), { question, views, authority, researchers, requiredSources, citationAgent: 'citation' })
    },
    async onEvent(s, e) {
      if (e.kind === 'settled' && e.agent.id === agents.get(lead).id && w.final && w.finalTurn === e.turn.id)
        return s.finish(w.final)
      if (w.final || !['changed', 'settled'].includes(e.kind)) return
      const offer = (name, key, value) => s.input(agents.get(name), value, { ifIdle: true, key })
      for (const name of researchers) {
        const sources = Object.keys(w.allocations).filter(x => w.allocations[x] === name && !w.completed.includes(x))
        if (sources.length) await offer(name, JSON.stringify(sources), { actor: name, question, assignedSources: sources })
      }
      if (w.report && !w.audited) {
        await offer('citation', 'draft-' + w.draftVersion,
          { actor: 'citation', claims: w.report, instruction: instructions.audit })
      }
      if (w.audited) await offer(lead, 'audited-' + w.draftVersion, w.audited)
      else {
        const failed = w.calls.filter(call => call.op === 'source' && call.value.status === 'failed').length
        if (w.discoveries.length || failed) await offer(lead, 'findings-' + w.discoveries.length + '-unavailable-' + failed,
          { actor: lead, event: instructions.findings })
      }
    }
  }
}
