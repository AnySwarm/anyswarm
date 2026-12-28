import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHost } from '@anyswarm/core/run';
import { sessionProfile, localWorktree, type SessionEvent } from '@anyswarm/core/sessions';
import { scaleMASTrial } from '../../../../examples/swarm-program/expressiveness/reference/scalemas/program.js';
import { scaleMASHistoryEnvironment } from '../../../../examples/swarm-program/expressiveness/reference/scalemas/history.js';
import { request } from '../../../../examples/swarm-program/expressiveness/common.js';
import { controlledResponses, prompts } from '../loopback.js';

/** Original installed Codex client, deterministic loopback responses only. The
 * observer checks the inputs actually received by the endpoint after rewrites,
 * rather than a composed context snapshot. No fixture text becomes a tool reply. */
export async function nativeHistoryProbe(work: string) {
  const binary = process.env.FIDELITY_CODEX;
  if (!binary) return { blocked: 'Set FIDELITY_CODEX to an isolated installed native Codex executable' };
  let actions = 0;
  const summaries: Array<{ previousSummary: string; turns: unknown[] }> = [];
  const decisions: Array<{ summary: string; turns: unknown[] }> = [];
  const decisionRequests: string[] = [];
  const final = {
    subtask: 'Check opening date',
    artifact: 'The archive gives 1998.',
    rationale: 'resource:archive: the inspected register explicitly supplies 1998.',
    references: ['resource:archive'],
  };
  const endpoint = await controlledResponses(
    (body) => {
      const texts = prompts(body);
      const data = JSON.parse(texts.at(-1)!);
      if ('previousSummary' in data) {
        summaries.push(data);
        return 'Model summary ' + summaries.length + ': resource:archive is the original register.';
      }
      decisions.push(data);
      decisionRequests.push(JSON.stringify(body));
      if (actions === 17) return JSON.stringify({ kind: 'final', answer: final });
      const turn = actions++;
      return JSON.stringify({
        kind: 'action',
        ...(turn === 0
          ? { name: 'knowledge_visit_messages', arguments: { addresses: ['missing'] } }
          : turn === 16
            ? { name: 'resources_inspect_resource', arguments: { address: 'resource:archive' } }
            : { name: 'knowledge_search_datastore', arguments: { query: 'history-action-' + turn } }),
      });
    },
    22,
    false,
  );
  const names = new Map<string, string>();
  const trial = scaleMASTrial({
    members: ['reader'],
    resources: [{ address: 'resource:archive', text: 'Archive register reports opening in 1998.' }],
    prompt: 'Determine the opening date and provide its evidence.',
    onMember: (name, agent) => names.set(agent.id, name),
  });
  const events: Array<{ kind: string; value: unknown }> = [];
  const native: SessionEvent[] = [];
  const host = createHost({
    managed: trial.managed,
    profiles: {
      peer: sessionProfile({
        environment: scaleMASHistoryEnvironment(localWorktree({ root: join(work, 'history-native-leases') }), {
          store: trial.store,
          memberName: (id) => names.get(id)!,
          observe: (event) => events.push(event),
        }),
        settings: {
          backend: 'codex',
          model: 'fidelity-controlled',
          effort: 'medium',
          apiKey: 'local-controlled-only',
          baseUrl: endpoint.baseUrl,
          workspace: 'tools-only',
          binary,
          instructions: trial.roles.peer.instructions,
        },
        tools: trial.roles.peer.tools,
        observe: (event) => native.push(event),
      }),
    },
  });
  let handle: Awaited<ReturnType<typeof host.start>> | undefined;
  try {
    handle = await host.start(
      trial.program,
      null,
      { ...trial.limits, turnMs: 90_000, deadlineMs: 100_000 },
      request('history-native'),
    );
    const report = await handle.result();
    assert.equal(endpoint.trace.errors.length, 0);
    assert(endpoint.trace.requests.every((body) => body.model === 'fidelity-controlled'));
    assert.equal(summaries.length, 2, JSON.stringify({ report, events, native, endpoint: endpoint.trace }));
    assert.equal(decisions.length, 18);
    assert.equal(summaries[0].previousSummary, '');
    assert.equal(summaries[0].turns.length, 7);
    assert.match(summaries[1].previousSummary, /^Model summary 1:/);
    assert.equal(summaries[1].turns.length, 7);
    assert.equal(decisions[9].turns.length, 9);
    assert.equal(decisions[10].turns.length, 3);
    assert.match(decisions[10].summary, /^Model summary 1:/);
    assert.deepEqual(decisions[10].turns.slice(0, 2), decisions[9].turns.slice(-2));
    assert.match(JSON.stringify(decisions[10].turns[2]), /history-action-9/);
    // First rewrite evicts the rejected first action, and second rewrite evicts
    // every first-window action from the actual native model input.
    assert(!JSON.stringify(decisions[10].turns).includes('missing'));
    assert(!decisionRequests[10].includes('missing'));
    assert(!decisionRequests[17].includes('history-action-13'));
    assert.equal(decisions[17].turns.length, 3);
    assert.match(decisions[17].summary, /^Model summary 2:/);
    assert(!JSON.stringify(decisions[17].turns).includes('history-action-13'));
    assert.equal(trial.store.actions.reader, 17);
    assert.equal(trial.store.trace[0].reply.status, 'rejected');
    assert.deepEqual(events.find((event) => event.kind === 'final')?.value, {
      answer: final,
      evidence: {
        roots: ['resource:archive'],
        nodes: [
          {
            address: 'resource:archive',
            kind: 'resource',
            sha256: (await import('node:crypto'))
              .createHash('sha256')
              .update('Archive register reports opening in 1998.')
              .digest('hex'),
          },
        ],
      },
      verified: { checked: 1, missing: [], changed: [] },
    });
    assert.equal(report.execution, 'stopped');
    assert.equal(report.resources, 'released');
    return {
      raw: { report, events, native, requests: endpoint.trace, decisions, summaries, actions: trial.store.trace },
      record: Buffer.from(await handle.exportRecord()).toString('utf8'),
    };
  } finally {
    if (handle) await handle.stop(request('history-cleanup'));
    await endpoint.close();
  }
}
