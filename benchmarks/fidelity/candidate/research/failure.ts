import { createHost } from '@anyswarm/core/run';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { waitForAny, type Activation, type AgentPort, type Json } from '@anyswarm/core/build';
import { bound, request } from '../../../../examples/swarm-program/expressiveness/common.js';
import { researchLiveTrial } from '../../../../examples/swarm-program/expressiveness/reference/research/live.js';
import type { Input } from '../R.js';
/** Full controlled actor path; conclusions are projected only from the delivered Host result. */
export async function runFailure(input: Input, _work: string, slowObserver = false) {
  const researchers = input.researchers as [string, string],
    lead = input.lead ?? 'lead';
  const trial = researchLiveTrial({
    ...input,
    researchers,
    authority: input.authority ?? 'registry.txt',
    unavailableSources: input.failSources,
  });
  const investigators: { actor: string; agentId: string; turnId: string }[] = [];
  const starts: string[] = [],
    observations: any[] = [];
  let serial = 0,
    submitted = false,
    gaps = 0;
  const controllerReady = Promise.withResolvers<void>();
  const firstTurn = Promise.withResolvers<Activation>();
  const firstPublished = Promise.withResolvers<void>();
  const invoke = async (port: AgentPort, actor: string, op: string, args: unknown = {}) => {
    const value = (
      await port.invoke(await bound(port, 'research'), op, args as Json, request('r07-' + serial++))
    ).value as any;
    return value;
  };
  const leadExecutor = scriptExecutor(async (port) => {
    starts.push(lead);
    const memory = await invoke(port, lead, 'memory');
    if (!memory.plan.length) {
      for (let i = 0; i < (slowObserver ? 24 : 1); i++)
        await invoke(port, lead, 'plan', { views: input.views });
      for (const [i, source] of (input.requiredSources ?? []).entries())
        await invoke(port, lead, 'assign', { child: researchers[i], document: source });
      return;
    }
    const incoming = port.cause.kind === 'change' ? {} : (port.cause.value as Record<string, unknown>);
    if (Array.isArray(incoming.citationAudit)) {
      const result = await invoke(
        port,
        lead,
        'finish',
        input.unsupportedComplete ? { answer: 'All required source perspectives were checked.' } : {},
      );
      if (result.status === 'rejected') throw Error('Lead delivery rejected: ' + result.code);
      return;
    }
    const observed = await invoke(port, lead, 'findings');
    const attempted = new Set([...observed.findings.map((f: any) => f.source), ...observed.unavailable]);
    if (submitted || !(input.requiredSources ?? []).every((source) => attempted.has(source))) return;
    submitted = true;
    await invoke(port, lead, 'submit', {
      claims: observed.findings.map((f: any) => ({
        text: f.finding,
        citation: { source: f.source, paragraph: 0 },
      })),
      missingSources: (input.requiredSources ?? []).filter(
        (source) => !observed.findings.some((f: any) => f.source === source),
      ),
    });
  });
  const workerExecutor = scriptExecutor(async (port) => {
    const actor = (port.cause as any).value?.actor;
    // Inputs are carried by public activation causes. The explicit source list is the task boundary.
    if (typeof actor !== 'string' || !researchers.includes(actor))
      throw Error('Missing investigator activation identity');
    const name = actor;
    starts.push(name);
    investigators.push({ actor: name, agentId: port.self.id, turnId: port.activation.id });
    if (name === input.failedInvestigator) {
      await firstPublished.promise;
      observations.push({
        actor: name,
        source: (input.requiredSources ?? [])[researchers.indexOf(name)],
        status: 'failed',
        error: 'controlled_investigator_failure',
      });
      throw Error('Controlled investigator failure');
    }
    const tasks = await invoke(port, name, 'task');
    for (const { source } of tasks.tasks) {
      const result = await invoke(port, name, 'source', { source });
      if (result.status === 'failed')
        observations.push({ actor: name, source, status: 'failed', error: result.error });
      else {
        const finding = result.paragraphs.join('\n');
        await invoke(port, name, 'publish', { source, finding });
        observations.push({ actor: name, source, status: 'completed', finding });
        firstPublished.resolve();
      }
    }
  });
  const citationExecutor = scriptExecutor(async (port) => {
    starts.push('citation');
    const { claims } = await invoke(port, 'citation', 'citation_task');
    for (const claim of claims) await invoke(port, 'citation', 'source', { source: claim.citation.source });
    await invoke(port, 'citation', 'audit', { claims });
  });
  const program = {
    ...trial.program,
    async setup(s: Parameters<typeof trial.program.setup>[0], value: null) {
      return trial.program.setup(
        {
          ...s,
          async activate(agent, input, req) {
            const turn = await s.activate(agent, input, req);
            firstTurn.resolve(turn);
            return turn;
          },
        },
        value,
      );
    },
    async controller(c: Parameters<NonNullable<typeof trial.program.controller>>[0], value: null) {
      if (slowObserver) await controllerReady.promise;
      return trial.program.controller!(
        {
          ...c,
          async *watch(target, options) {
            try {
              yield* c.watch(target, options);
            } catch (error) {
              if ((error as { code?: string }).code === 'GAP') gaps++;
              throw error;
            }
          },
        },
        value,
      );
    },
  };
  const host = createHost({
    window: slowObserver ? 4 : undefined,
    managed: trial.managed,
    profiles: {
      lead: { provider: localProvider(), executor: leadExecutor },
      researcher: { provider: localProvider(), executor: workerExecutor },
      citation: { provider: localProvider(), executor: citationExecutor },
    },
  });
  const handle = await host.start(
    program,
    null,
    { ...trial.limits, turnMs: 5000, deadlineMs: 15000 },
    request('r07'),
  );
  try {
    if (slowObserver) {
      await waitForAny(handle, [await firstTurn.promise]);
      controllerReady.resolve();
    }
    const report = await handle.result();
    if (report.execution !== 'stopped' || report.resources !== 'released')
      throw Error('Research cleanup incomplete');
    const delivered = report.result as any;
    const failed = report.outcome !== 'completed';
    if (failed !== !!(input.failedInvestigator || input.unsupportedComplete))
      throw Error('Unexpected Research outcome: ' + report.outcome);
    if (!failed && !delivered) throw Error('Research failed to deliver');
    const ordered = observations.sort((a, b) => researchers.indexOf(a.actor) - researchers.indexOf(b.actor));
    const conclusion = failed ? { status: 'failed', delivered: false } : delivered;
    return {
      events: [
        { key: 'researchers', value: ordered },
        { key: 'conclusion', value: conclusion },
      ],
      raw: {
        calls: trial.workspace.calls,
        starts,
        investigators,
        report,
        delivered,
        gaps,
        resources: report.resources,
        execution: report.execution,
      },
      records: [Buffer.from(await handle.exportRecord()).toString('utf8')],
    };
  } finally {
    await handle.stop(request('r07-cleanup'));
  }
}
