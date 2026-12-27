import { setTimeout } from 'node:timers/promises';
import { defineSwarm, type AgentPort, type Json } from '@anyswarm/core/build';
import { localProvider, scriptExecutor, type ManagedDefinition } from '@anyswarm/core/adapters';
import { createHost } from '@anyswarm/core/run';
import { bound, initial, inspect, integer, invalid, limits, object, recordMedium, request,
  requireThat, text, type MediumCall } from './common.js';

export type ResearchSource = { id: string; year: number };
export type ResearchTask = { sources: ResearchSource[]; registry: ResearchSource };
export type Assignment = { child: string; source: ResearchSource; issuer: string };
export type Finding = { author: string; source: string; year: number; evidence: string };
export type ResearchState = { assignments: Assignment[]; findings: Finding[] };
const route = (effect: 'read' | 'write') => ({ topic: 'state', effect });

/** Assignments and findings are domain data. Agent creation uses the scoped AgentPort. */
export const researchMedium: ManagedDefinition = {
  manifest: { assign: route('write'), assignment: route('read'), publish: route('write'), inspect: route('read') },
  run(tx, { subject, op, input }) {
    const assignments = (tx.get('assignments') ?? []) as Assignment[];
    const findings = (tx.get('findings') ?? []) as Finding[];
    if (op === 'inspect') return { assignments, findings };
    if (op === 'assignment') return assignments.filter(a => a.child === subject);
    const data = object(input);
    if (op === 'assign') {
      const child = text(data.child, 128);
      const source = object(data.source);
      const record = { child, source: { id: text(source.id, 64), year: integer(source.year, 1, 9999) }, issuer: subject };
      if (assignments.some(a => a.child === child)) return invalid('CONFLICT');
      tx.put('assignments', [...assignments, record]);
      return record;
    }
    const assigned = assignments.find(a => a.child === subject);
    if (!assigned || findings.some(f => f.author === subject)) return invalid('CONFLICT');
    const finding: Finding = { author: subject, source: assigned.source.id,
      year: integer(data.year, 1, 9999), evidence: text(data.evidence) };
    tx.put('findings', [...findings, finding]);
    tx.append('state', finding);
    return finding;
  },
};

export const researchLeadOps = ['assign', 'inspect', 'read', 'subscribe'] as const;
export const researchHelperOps = ['assignment', 'publish'] as const;

export const researchProgram = defineSwarm<ResearchTask>({
  name: 'lead-research',
  async setup(s, task) {
    const evidence = await s.mount('research', { adapter: 'research', ownership: 'owned', config: {} }, request('research'));
    const output = await s.mount('answer', {
      adapter: 'm1.stream', ownership: 'owned', config: { topics: ['done'] },
    }, request('answer'));
    const lead = await s.spawn({ name: 'lead', profile: 'lead' }, request('lead'));
    await s.bind(lead, evidence, [{ topic: 'state', ops: [...researchLeadOps, ...researchHelperOps] }], initial('lead-evidence'));
    await s.bind(lead, output, [{ topic: 'done', ops: ['append'] }], initial('lead-output'));
    await s.delegate({ name: 'research', issuer: lead, profile: 'helper', maxChildren: 3, allowInitialStart: true,
      childGrants: [{ name: 'investigate', medium: evidence, grants: [{ topic: 'state', ops: researchHelperOps }] }],
    }, request('delegation'));
    await s.finishOn({ medium: output, topic: 'done' }, request('finish'));
    await s.activate(lead, task, request('question'));
  },
});

export function verifyResearch(calls: readonly MediumCall[], expectedChildren: number) {
  const assignments = calls.filter(c => c.op === 'assign');
  const findings = calls.filter(c => c.op === 'publish');
  requireThat(assignments.length === expectedChildren && findings.length === expectedChildren,
    'Incorrect evidence-dependent delegation');
  requireThat(new Set(findings.map(f => f.subject)).size === expectedChildren, 'Repeated helper identity');
  const last = calls.findLast(c => c.op === 'inspect');
  requireThat(last && (last.value as ResearchState).findings.length === expectedChildren,
    'Lead has not inspected all findings');
  if (expectedChildren === 3) {
    const third = calls.indexOf(assignments[2]);
    const previous = calls.slice(0, third).findLast(c => c.op === 'inspect');
    const years = (previous?.value as ResearchState | undefined)?.findings.map(f => f.year) ?? [];
    requireThat(years.length === 2 && new Set(years).size === 2, 'Third helper preceded conflicting evidence');
  }
}

export async function runResearch(years: readonly number[], maxConcurrent = 1) {
  requireThat(years.length >= 1 && years.length <= 2, 'Expected one or two initial sources');
  const calls: MediumCall[] = [];
  const context = new Map<string, ResearchTask>();
  const recruited = new Map<string, number>();
  let year = 0;
  let children = 0;
  let active = 0;
  let peak = 0;
  const recruit = async (port: AgentPort, source: ResearchSource) => {
    const n = recruited.get(port.self.id) ?? 0;
    const child = await port.spawn('research', request('child-' + n));
    recruited.set(port.self.id, n + 1);
    children++;
    await port.bind(child, 'research', 'investigate', initial('grant-' + n));
    await port.invoke(await bound(port, 'research'), 'assign', { child: child.id, source }, request('assignment-' + n));
    await port.startChild(child, 'research', request('start-' + n));
  };
  const host = createHost({ managed: { research: recordMedium(researchMedium, calls) }, profiles: {
    lead: { provider: localProvider(), executor: scriptExecutor(async port => {
      const medium = await bound(port, 'research');
      if (port.cause.kind === 'start') {
        const task = port.cause.value as ResearchTask;
        context.set(port.self.id, task);
        await port.wakeOnSelf({ source: { medium, topic: 'state' }, after: 'now' }, request('results'));
        for (const source of task.sources) await recruit(port, source);
        return; // Waiting releases the only execution permit.
      }
      requireThat(port.cause.kind === 'change', 'Expected finding');
      const page = await port.changes(port.cause.wake, { limit: 8 });
      const result = await port.invoke(medium, 'inspect', {}, request('inspect-' + port.activation.id));
      const state = result.value as ResearchState;
      await port.ack(port.cause.wake.subscription, page.proof, request('ack-' + port.activation.id));
      const expected = recruited.get(port.self.id)!;
      if (state.findings.length < expected) return;
      const task = context.get(port.self.id)!;
      const answers = new Set(state.findings.map(f => f.year));
      if (answers.size > 1 && expected === task.sources.length) {
        await recruit(port, task.registry);
        return;
      }
      year = expected > task.sources.length
        ? state.findings.find(f => f.source === task.registry.id)!.year : state.findings[0].year;
      await port.invoke(await bound(port, 'answer'), 'append', {
        topic: 'done', data: { year, sources: state.findings.map(f => f.source) },
      }, request('answer'));
    }) },
    helper: { provider: localProvider(), delegable: true, executor: scriptExecutor(async port => {
      const medium = await bound(port, 'research');
      const assignments = await port.invoke(medium, 'assignment', {}, request('read'));
      const [assignment] = assignments.value as Assignment[];
      requireThat(assignment, 'Missing investigation');
      active++; peak = Math.max(peak, active);
      await setTimeout(5); // Bounded synthetic I/O demonstrates overlapping helper activations.
      active--;
      await port.invoke(medium, 'publish', { year: assignment.source.year,
        evidence: 'Checked source ' + assignment.source.id }, request('finding'));
    }) },
  } });
  const task: ResearchTask = { sources: years.map((year, i) => ({ id: 'source-' + i, year })),
    registry: { id: 'registry', year: 2001 } };
  const handle = await host.start(researchProgram, task, {
    ...limits(4, 12), maxConcurrent, maxSubscriptions: 1,
  }, request('research-run'));
  const result = await inspect(handle);
  verifyResearch(calls, children);
  return { ...result, calls, children, year, peak };
}
