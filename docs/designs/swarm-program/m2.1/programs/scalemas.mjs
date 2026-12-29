// S · both descriptors share the same per-actor action budget. Search and visit charge too.
export function scaleMAS({ members, prompt, memberPrompts, knowledge, resources, store, autoSteps = true }) {
  return {
    name: 'scalemas-paper-v1',
    until: 'initial-turns',
    async setup(s) {
      for (const name of members) {
        await s.spawn({ name, profile: 'peer', use: [knowledge, resources],
          prompt: memberPrompts?.[name] ?? prompt })
      }
    },
    async onEvent(s, e) {
      if (autoSteps && e.kind === 'settled' && e.turn.initial) await store.step()
    },
    result: () => ({ messages: store.messages.length, steps: store.groupStep })
  }
}
