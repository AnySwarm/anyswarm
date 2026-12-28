import { Queue } from './queue.js';
import { createHost } from '@anyswarm/core/run';
import { localProvider, scriptExecutor, type AttachedMedium } from '@anyswarm/core/adapters';
import type { AgentPort, Json } from '@anyswarm/core/build';
import { bound, request } from '../../../examples/swarm-program/expressiveness/common.js';
import { researchTrial } from '../../../examples/swarm-program/expressiveness/reference/research/program.js';

type Input = {
  question: string;
  researchers: string[];
  views: { view: string; source: string }[];
  documents: Record<string, string[]>;
  scenario: string;
  requests?: { actor: string; source: string }[];
  initialSources?: string[];
  authority?: string;
  claims?: unknown[];
  lead?: string;
  authorizedChildren?: string[];
  revoked?: string[];
  document?: string;
  attempts?: unknown[];
  requiredSources?: string[];
  failSources?: string[];
};
export async function run({
  input,
}: {
  id: string;
  vector: string;
  input: Input;
  work: string;
  seed: string;
  variant: string;
}) {
  const events: { key: string; value: unknown }[] = [],
    raw: Record<string, unknown> = {};
  const lead = input.lead ?? 'lead';
  const members = [...new Set([lead, ...(input.authorizedChildren ?? input.researchers), 'citation'])];
  const names = new Map<string, string>(),
    queues = new Map(members.map((name) => [name, new Queue()]));
  const starts: { actor: string; cause: unknown }[] = [];
  const restarted = Promise.withResolvers<void>();
  const allReady = Promise.withResolvers<void>();
  let ready = 0;
  const requests = input.requests ?? [];
  const arrival = Promise.withResolvers<void>();
  let inFlight = 0,
    peak = 0,
    released = 0;
  const retrievalTrace: { actor: string; source: string; phase: string; at: number }[] = [];
  const trial = researchTrial({
    ...input,
    unavailableSources: input.failSources,
    members,
    retrieval: input.scenario === 'parallel',
    autoFinish: input.scenario !== 'plan',
    onMember: (name, agent) => names.set(agent.id, name),
  });
  const retrieval: AttachedMedium = {
    manifest: { retrieve: { topic: 'state', effect: 'read' } },
    capabilities: [],
    async invoke(action) {
      const { source } = action.input as { source: string };
      const actor = names.get(action.subject)!;
      retrievalTrace.push({ actor, source, phase: 'request', at: performance.now() });
      peak = Math.max(peak, ++inFlight);
      if (inFlight === requests.length) arrival.resolve();
      await arrival.promise;
      released++;
      retrievalTrace.push({ actor, source, phase: 'response', at: performance.now() });
      inFlight--;
      return { value: { actor, source, finding: input.documents[source].join('\n') }, effect: 'none' };
    },
    async disconnect() {
      arrival.resolve();
    },
  };
  let ordinal = 0;
  const executor = scriptExecutor(async (port: AgentPort) => {
    const actor = names.get(port.self.id)!;
    starts.push({ actor, cause: port.cause });
    if (actor === lead && starts.filter((row) => row.actor === lead).length === 2) restarted.resolve();
    if (++ready === members.length) allReady.resolve();
    for (;;) {
      const job = await queues.get(actor)!.next();
      if (!job) break;
      try {
        if (job.op === 'parallel_retrieve') {
          const medium = await bound(port, 'retrieval');
          job.resolve(
            await Promise.all(
              (job.input as unknown as { source: string }[]).map(
                async (item) =>
                  (await port.invoke(medium, 'retrieve', item, request('retrieve-' + ordinal++))).value,
              ),
            ),
          );
        } else
          job.resolve(
            (
              await port.invoke(
                await bound(port, 'research'),
                job.op,
                job.input,
                request('tool-' + ordinal++),
              )
            ).value,
          );
      } catch (error) {
        job.reject(error);
      }
    }
  });
  const host = createHost({
    managed: trial.managed,
    attached: { retrieval: () => retrieval },
    profiles: {
      lead: { provider: localProvider(), executor },
      researcher: { provider: localProvider(), executor },
      citation: { provider: localProvider(), executor },
    },
  });
  const handle = await host.start(
    trial.program,
    null,
    { ...trial.limits, maxConcurrent: members.length, turnMs: 30_000, deadlineMs: 60_000 },
    request('research'),
  );
  try {
    await allReady.promise;
    const invoke = (actor: string, op: string, args: unknown = {}) =>
      queues.get(actor)!.invoke<Record<string, any>>(op, args);
    if (input.scenario === 'plan') {
      const memory = await invoke(lead, 'plan', { views: input.views });
      queues.get(lead)!.close();
      queues.set(lead, new Queue());
      // End the first bounded activation and open a fresh application context.
      // Its input contains no prior conversation or plan; recovery uses the Medium.
      await trial.activateMember(lead, { retainedConversation: [] });
      await restarted.promise;
      events.push({ key: 'memory', value: memory }, { key: 'context', value: await invoke(lead, 'rotate') });
    } else if (input.scenario === 'delegation') {
      const tasks = [];
      const discoveries = [];
      for (const [i, view] of input.views.entries()) {
        const actor = input.researchers[i];
        const task = {
          actor,
          objective: `Investigate ${view.view} for ${input.question}`,
          boundary: [view.source],
          tools: ['search', 'open'],
          returnFormat: { finding: 'text', citations: ['source', 'paragraph'] },
        };
        await invoke(lead, 'assign', {
          child: actor,
          document: view.source,
          objective: task.objective,
          boundary: task.boundary,
          tools: task.tools,
          returnFormat: task.returnFormat,
        });
        const assigned = (await invoke(actor, 'task')).tasks[0];
        tasks.push({
          actor,
          objective: assigned.objective,
          boundary: assigned.boundary,
          tools: assigned.tools,
          returnFormat: assigned.returnFormat,
        });
        const source = await invoke(actor, 'source', { source: view.source });
        const result = await invoke(actor, 'publish', {
          source: view.source,
          finding: source.paragraphs.join('\n'),
        });
        if (result.actor !== actor || result.source !== view.source || typeof result.finding !== 'string')
          throw Error('Research finding was not published by its assigned member');
        discoveries.push({
          actor: result.actor,
          source: result.source,
          contextSources: [view.source],
          finding: result.finding,
        });
      }
      events.push(
        { key: 'tasks', value: tasks },
        {
          key: 'discoveries',
          value: discoveries,
        },
      );
    } else if (input.scenario === 'parallel') {
      const grouped = new Map<string, { source: string }[]>();
      for (const item of requests)
        grouped.set(item.actor, [...(grouped.get(item.actor) ?? []), { source: item.source }]);
      const findings = (
        await Promise.all([...grouped].map(([actor, items]) => invoke(actor, 'parallel_retrieve', items)))
      ).flat();
      const starts = retrievalTrace.filter((x) => x.phase === 'request').map((x) => x.at),
        ends = retrievalTrace.filter((x) => x.phase === 'response').map((x) => x.at);
      events.push(
        {
          key: 'parallel',
          value: {
            requestCount: starts.length,
            actors: [...new Set(requests.map((x) => x.actor))],
            sources: requests.map((x) => x.source),
            peakInFlight: peak,
            responsesAfterBarrier: released,
            intervalRelation: Math.max(...starts) <= Math.min(...ends) ? 'overlap' : 'disjoint',
          },
        },
        { key: 'findings', value: findings },
      );
      raw.retrieval = retrievalTrace;
    } else if (input.scenario === 'evidence') {
      for (const [index, source] of (input.initialSources ?? []).entries()) {
        const actor = input.researchers[index];
        await invoke(lead, 'assign', { child: actor, document: source });
        const document = await invoke(actor, 'source', { source });
        await invoke(actor, 'publish', { source, finding: document.paragraphs.join('\n') });
      }
      const result = await invoke(lead, 'evidence', {
        sources: input.initialSources,
        authority: input.authority,
      });
      if (result.decision.source) {
        const source = result.decision.source as string,
          actor = input.researchers[0];
        await invoke(lead, 'assign', { child: actor, document: source });
        const document = await invoke(actor, 'source', { source });
        const finding = await invoke(actor, 'publish', { source, finding: document.paragraphs.join('\n') });
        result.causalActions.push({ kind: 'read', source, finding: finding.finding });
      }
      for (const key of ['initialFindings', 'decision', 'causalActions'])
        events.push({ key, value: result[key] });
    } else if (input.scenario === 'citations') {
      for (const [index, view] of input.views.entries()) {
        const actor = input.researchers[index];
        await invoke(lead, 'assign', { child: actor, document: view.source });
        const document = await invoke(actor, 'source', { source: view.source });
        await invoke(actor, 'publish', { source: view.source, finding: document.paragraphs[0] });
      }
      const { findings } = await invoke(lead, 'findings');
      if (findings.length !== input.views.length) throw Error('Incomplete research before citation review');
      await invoke(lead, 'submit', { claims: input.claims });
      for (const claim of input.claims ?? [])
        await invoke('citation', 'source', {
          source: (claim as { citation: { source: string } }).citation.source,
        });
      const result = await invoke('citation', 'audit', { claims: input.claims });
      events.push(
        { key: 'citationAudit', value: result.citationAudit },
        { key: 'finalReport', value: result.finalReport },
      );
    } else if (input.scenario === 'assignment') {
      for (const child of input.revoked ?? []) trial.workspace.revoke(child);
      const assignments = [];
      for (const target of input.attempts ?? []) {
        const before = structuredClone(trial.workspace.allocations);
        const reply = await invoke(lead, 'assign', { child: target, document: input.document });
        assignments.push({ target, reply, before, after: structuredClone(trial.workspace.allocations) });
      }
      events.push(
        { key: 'assignments', value: assignments },
        { key: 'allocation', value: trial.workspace.allocations },
      );
    } else if (input.scenario === 'failure') {
      const researchers = [];
      for (const [i, source] of (input.requiredSources ?? []).entries()) {
        const actor = input.researchers[i];
        await invoke(lead, 'assign', { child: actor, document: source });
        const result = await invoke(actor, 'source', { source });
        if (result.status === 'failed')
          researchers.push({ actor, source, status: result.status, error: result.error });
        else {
          await invoke(actor, 'publish', { source, finding: result.paragraphs.join('\n') });
          researchers.push({ actor, source, status: 'completed', finding: result.paragraphs.join('\n') });
        }
      }
      const findings = (await invoke(lead, 'findings')).findings as { source: string }[];
      const missing = (input.requiredSources ?? []).filter(
        (source) => !findings.some((f) => f.source === source),
      );
      events.push(
        { key: 'researchers', value: researchers },
        {
          key: 'conclusion',
          value: {
            status: missing.length ? 'uncertain' : 'complete',
            missing,
            supportedSources: findings.map((f) => f.source),
            claim: missing.length
              ? 'The available evidence is incomplete.'
              : 'All required source perspectives were checked.',
          },
        },
      );
    } else throw Error('Unknown research stimulus');
    for (const queue of queues.values()) queue.close();
    if (input.scenario === 'plan') await handle.stop(request('rotation-complete'));
    const report = await handle.result();
    if (report.resources !== 'released' || report.execution !== 'stopped')
      throw Error('Research resources not released');
    return {
      events,
      raw: {
        ...raw,
        starts,
        calls: trial.workspace.calls,
        resources: report.resources,
        execution: report.execution,
      },
      records: [Buffer.from(await handle.exportRecord()).toString('utf8')],
    };
  } finally {
    arrival.resolve();
    for (const queue of queues.values()) queue.close();
    await handle.stop(request('cleanup'));
  }
}
