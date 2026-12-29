// B · tools-only peers. The operator stops the run; verifyBoard scores it separately.
export function passiveBoard({ board, fragments }) {
  return {
    name: 'passive-board',
    async setup(s) {
      for (const [i, prompt] of fragments.entries()) {
        await s.spawn({ name: 'peer-' + i, profile: 'peer', use: [board], prompt })
      }
    }
  }
}
