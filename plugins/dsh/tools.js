// DSH owns the sessions, completion notices, admission, permissions and model.
// Retain only the exact activation handles this instance can dispose.
export function swarmTools(subagents) {
  const byOwner = new WeakMap();
  function owner({ agent, signal }) {
    signal.throwIfAborted();
    if (!agent || subagents.rootOf(agent) !== agent) {
      throw new Error('FreeSwarm requires the active root DSH session.');
    }
    return agent;
  }

  return [{
    name: 'swarm_start',
    host: 'independent',
    description: 'On explicit request, start or add local DSH peers working on one goal in your current directory. ' +
      'Only the root can start peers. Returns their names immediately after launch. Use list_agents and send_message to follow up.',
    parameters: {
      goal: { type: 'string', required: true, description: 'Shared objective, constraints and verification criteria.' },
      count: { type: 'integer', description: 'Number of new peers, 1–6. Defaults to 2.' },
    },
    output: {
      schema: { type: 'array', items: { type: 'string' } },
      render: (_, names) => [{ type: 'text', text: 'Started DSH peers: ' + names.join(', ') }],
    },
    async execute(args, exec) {
      const parent = owner(exec);
      const { goal, count = 2 } = args;
      if (!goal.trim() || !Number.isSafeInteger(count) || count < 1 || count > 6 ||
        Object.keys(args).some(key => key !== 'goal' && key !== 'count')) {
        throw new Error('Expected only a nonempty goal and optional count from 1 to 6.');
      }
      const provider = subagents.getProvider('spawn');
      const local = provider?.continuable ?? (typeof provider?.prepareContinuable === 'function');
      if (!local || provider.inheritsParentContext !== false) {
        throw new Error('Enable the DSH in-process spawn provider for fresh sessions.');
      }
      // 0.2 checks capacity inside startActivation. 0.3 also exposes a batch preflight.
      if (typeof subagents.capacityOf === 'function') {
        const { running, limit } = subagents.capacityOf(parent);
        if (running + count > limit) throw new Error('Insufficient DSH capacity. Check list_agents before adding peers.');
      }
      const maxDepth = subagents.resolveMaxDepth();
      if (maxDepth === 0) throw new Error('DSH delegation is disabled.');
      const state = byOwner.get(parent) ?? { members: new Map(), sequence: 0 };
      byOwner.set(parent, state);
      const { members } = state;
      const batchId = ++state.sequence;
      const batch = [];
      try {
        for (let i = 0; i < count; i++) {
          exec.signal.throwIfAborted();
          const peer = await subagents.startActivation({
            parent, provider: 'spawn', delivery: 'parent', signal: exec.signal, maxDepth,
            label: 'FreeSwarm peer ' + (i + 1) + '/' + count,
            prompt: [{ type: 'text', text: [
              'You are a FreeSwarm peer. Work with the other peers in this shared directory.',
              'Organize yourselves via project files. Preserve existing edits and avoid conflicting writes.',
              'Do not spawn additional agents. Return evidence of your work and any unresolved issues.',
              '', goal,
            ].join('\n') }],
          });
          batch.push(peer);
          members.set(peer.name, { peer, batch: batchId, started: performance.now() });
          const forget = () => {
            if (members.get(peer.name)?.peer === peer) members.delete(peer.name);
          };
          void peer.result.then(forget, forget);
        }
        exec.signal.throwIfAborted();
        return batch.map(peer => peer.name);
      } catch (error) {
        const cleanup = await Promise.allSettled(batch.map(peer => peer.dispose()));
        if (cleanup.some(result => result.status === 'rejected')) {
          throw new Error('FreeSwarm start failed and some cleanup is unconfirmed. Check list_agents.', { cause: error });
        }
        throw error;
      }
    },
  }, {
    name: 'swarm_status',
    host: 'independent',
    description: 'List live FreeSwarm peers this root can stop, grouped by launch batch. Use list_agents for host history after reload.',
    parameters: {},
    output: {
      schema: { type: 'array', items: { type: 'object', properties: {
        name: { type: 'string', required: true }, batch: { type: 'integer', required: true }, elapsedMs: { type: 'integer', required: true },
      }, additionalProperties: false } },
      render: (_, rows) => [{ type: 'text', text: rows.length
        ? rows.map(row => 'Batch ' + row.batch + ' · ' + row.name + ' · ' + Math.floor(row.elapsedMs / 1000) + 's · stoppable').join('\n')
        : 'No live peers tracked here. Check list_agents for other sessions and history.' }],
    },
    async execute(_, exec) {
      const members = byOwner.get(owner(exec))?.members;
      if (!members) return [];
      const now = performance.now();
      return Array.from(members, ([name, { batch, started }]) =>
        ({ name, batch, elapsedMs: Math.floor(now - started) }));
    },
  }, {
    name: 'swarm_stop',
    host: 'independent',
    description: 'Stop the live activation launched by swarm_start from this DSH root. Existing files and session history remain.',
    parameters: { name: { type: 'string', required: true, description: 'One peer name from swarm_start.' } },
    output: {
      schema: { type: 'string' },
      render: (_, name) => [{ type: 'text', text: 'Released DSH activation: ' + name }],
    },
    async execute({ name }, exec) {
      const members = byOwner.get(owner(exec))?.members;
      const peer = members?.get(name)?.peer;
      if (!peer) throw new Error('No live FreeSwarm activation for that peer in this root. Check list_agents.');
      await peer.dispose();
      if (members.get(name)?.peer === peer) members.delete(name);
      return name;
    },
  }];
}
