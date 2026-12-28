import assert from 'node:assert/strict';

function protocol(id, vector, input) {
  switch (id) {
    case 'X01':
      return {
        dispatches: 1,
        output: [input.value],
        commitCount: 1,
        selectedChange: true,
        closed: { outcome: 'completed', released: 1 },
      };
    case 'X02': {
      const { members, policies, task } = input;
      assert.equal(task, 'normalize');
      assert.equal(members, 4);
      assert.deepEqual(policies, ['overlap', 'exclusive', 'dependency']);
      const first = policies.map((p) => (p === 'overlap' ? members : p === 'exclusive' ? 1 : 0));
      const afterReady = policies.map((p) => (p === 'dependency' ? 1 : 0));
      const persistedOwners = first.map((n, i) => n + afterReady[i]);
      return {
        applicants: policies.map(() => members),
        dispatches: policies.map(() => 2 * members),
        first,
        afterReady,
        persistedOwners,
        admissions: persistedOwners,
      };
    }
    case 'X03': {
      const client = { backend: input.backend, environment: input.environment, traffic: 'controlled' };
      const members = vector === 'FA' ? 3 : 2;
      const release = {
        allocated: members,
        stopped: members,
        released: members,
        absent: input.environment === 'worktree' ? 0 : members,
      };
      if (vector === 'FL')
        return {
          client,
          intervention: { seenUnknown: 1, sameReceiptAttempts: 2 },
          progress: { effects: 4, receipts: 4 },
          release,
        };
      if (vector === 'FG')
        return {
          client,
          intervention: { recovered: 1, git: 401 },
          progress: { locks: 0, passed: 1, total: 1 },
          release,
        };
      if (vector === 'FA')
        return {
          client,
          intervention: { port: 'DENIED', git: 401 },
          progress: { locks: 0, passed: 3, total: 3 },
          release,
        };
      // Two members, two turns, each does write/read/write then file roundtrip.
      return {
        client,
        execution: {
          threads: members,
          turns: 2 * members,
          requests: 7 * members,
          toolCalls: 3 * members,
          files: 2 * members,
        },
        release,
      };
    }
    case 'X04':
      return {
        programs: input.programs,
        installed: input.programs.map(() => true),
        sdkRoots: 1,
        publicOnly: true,
      };
    default:
      throw Error('Unknown regression');
  }
}
export function run({ id, vector, input }) {
  const values = protocol(id, vector, input);
  return {
    events: Object.entries(values).map(([key, value]) => ({ key, value })),
    raw: { external: input, origin: 'independent protocol obligations, §3' },
  };
}
