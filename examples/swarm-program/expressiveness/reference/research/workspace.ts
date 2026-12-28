import type { Json } from '@anyswarm/core/build';

export type Citation = { source: string; paragraph: number };
export type ResearchOptions = {
  question: string;
  documents: Record<string, string[]>;
  lead?: string;
  unavailableSources?: string[];
};
export type ResearchPlan = { view: string; objective: string; source: string; status: string };
export type Discovery = { actor: string; source: string; finding: string };
export type Reply = Record<string, any>;
const rejected = () => ({ status: 'rejected', code: 'INVALID_RECIPIENT' });

/** Application policy, deliberately separate from scheduling and model decisions.
 * An assignment accepts a live, direct, authorized child ID, never a receipt. */
export class ResearchWorkspace {
  readonly lead: string;
  readonly children = new Map<string, { issuer: string; active: boolean }>();
  readonly allocations: Record<string, string> = {};
  readonly contracts = new Map<string, Record<string, unknown>>();
  readonly discoveries: Discovery[] = [];
  readonly calls: { actor: string; op: string; input: unknown; value: unknown }[] = [];
  plan: ResearchPlan[] = [];
  readonly completed: string[] = [];
  report: unknown[] | undefined;
  audited: Reply | undefined;
  final: unknown;
  constructor(readonly options: ResearchOptions) {
    this.lead = options.lead ?? 'lead';
  }
  authorize(child: string, issuer: string) {
    this.children.set(child, { issuer, active: true });
  }
  revoke(child: string) {
    const entry = this.children.get(child);
    if (entry) entry.active = false;
  }
  live(child: string) {
    return (
      this.children.get(child)?.active === true &&
      this.children.get(child)?.issuer === this.lead &&
      child !== this.lead
    );
  }
  call(actor: string, op: string, input: unknown): Reply {
    const data = input as Record<string, any>;
    const value = this.perform(actor, op, data ?? {});
    this.calls.push({ actor, op, input: structuredClone(input), value: structuredClone(value) });
    return value;
  }
  private perform(actor: string, op: string, data: Record<string, any>): Reply {
    if (actor !== this.lead && !this.live(actor) && actor !== 'citation') return rejected();
    if (op === 'submit') {
      if (actor !== this.lead) return rejected();
      this.report = structuredClone(data.claims);
      return { status: 'pending', claims: this.report };
    }
    if (op === 'citation_task') {
      if (actor !== 'citation') return rejected();
      return { claims: this.report ?? [] };
    }
    if (op === 'finish') {
      if (actor !== this.lead || !this.audited) return { status: 'rejected', code: 'UNVERIFIED' };
      this.final = { answer: data.answer, audit: this.audited };
      return { status: 'complete' };
    }
    if (op === 'plan') {
      if (actor !== this.lead) return rejected();
      this.plan = (data.views as { view: string; source: string }[]).map((view) => ({
        ...view,
        objective:
          (view as { objective?: string }).objective ?? `Investigate ${view.view} for ${this.options.question}`,
        status: 'pending',
      }));
      return this.memory();
    }
    if (op === 'memory') return this.memory();
    if (op === 'rotate')
      return {
        retainedConversation: [],
        reloadedPlan: structuredClone(this.plan),
        uncompleted: this.plan.filter((x) => x.status !== 'complete').map((x) => x.source),
      };
    if (op === 'assign') {
      if (
        actor !== this.lead ||
        typeof data.child !== 'string' ||
        !this.live(data.child) ||
        !this.options.documents[data.document] ||
        this.allocations[data.document]
      )
        return rejected();
      this.allocations[data.document] = data.child;
      if (data.objective)
        this.contracts.set(data.document, {
          objective: data.objective,
          boundary: data.boundary,
          tools: data.tools,
          returnFormat: data.returnFormat,
        });
      return { status: 'assigned', recipient: data.child, document: data.document };
    }
    if (op === 'task')
      return {
        tasks: Object.entries(this.allocations)
          .filter(([source, owner]) => owner === actor && !this.completed.includes(source))
          .map(([source]) => ({ source, ...this.contracts.get(source) })),
      };
    if (op === 'source') {
      if (actor !== 'citation' && actor !== this.lead && this.allocations[data.source] !== actor)
        return rejected();
      if (this.options.unavailableSources?.includes(data.source))
        return { status: 'failed', error: 'controlled_retrieval_unavailable' };
      if (!this.options.documents[data.source]) return { status: 'failed', error: 'source_unavailable' };
      return { source: data.source, paragraphs: [...this.options.documents[data.source]] };
    }
    if (op === 'publish') {
      if (this.allocations[data.source] !== actor) return rejected();
      const source = this.options.documents[data.source];
      if (typeof data.finding !== 'string' || !source?.some((text) => text.includes(data.finding)))
        return { status: 'rejected', code: 'UNSUPPORTED_FINDING' };
      const finding = { actor, source: data.source as string, finding: data.finding as string };
      this.discoveries.push(finding);
      this.completed.push(data.source);
      const planned = this.plan.find((x) => x.source === data.source);
      if (planned) planned.status = 'complete';
      return finding;
    }
    if (op === 'findings') return { findings: structuredClone(this.discoveries) };
    if (op === 'evidence') {
      const sources = data.sources as string[];
      const initialFindings = sources.map((source) => {
        const discovery = this.discoveries.find((f) => f.source === source);
        if (!discovery) throw Error('Independent evidence has not arrived');
        const text = discovery.finding;
        return { source, text, year: text.match(/\b\d{4}\b/)?.[0] ?? '' };
      });
      const conflict = new Set(initialFindings.map((f) => f.year)).size > 1;
      const source = conflict ? (data.authority as string) : null;
      const decision = { action: conflict ? 'delegate_verification' : 'synthesize', source };
      const causalActions: Record<string, string>[] = [
        ...initialFindings.map((f) => ({ kind: 'read', source: f.source, finding: f.text })),
      ];
      if (source) causalActions.push({ kind: 'delegate', source });
      return { initialFindings, decision, causalActions };
    }
    if (op === 'audit') {
      if (actor !== 'citation') return rejected();
      const claims = data.claims as { text: string; citation: Citation }[];
      const supported = (claim: string, citation: Citation) =>
        supports(claim, this.options.documents[citation.source]?.[citation.paragraph] ?? '');
      const citationAudit = claims.map(({ text: claim, citation: original }) => {
        const originalSupported = supported(claim, original);
        let final: Citation | undefined = originalSupported ? original : undefined;
        if (!final)
          for (const [source, paragraphs] of Object.entries(this.options.documents))
            for (const [paragraph] of paragraphs.entries()) {
              if (!final && supported(claim, { source, paragraph })) final = { source, paragraph };
            }
        return {
          claim,
          original,
          originalSupported,
          status: originalSupported ? 'supported' : final ? 'corrected' : 'unverified',
          final: final ?? original,
        };
      });
      const audit = {
        citationAudit,
        finalReport: citationAudit.map((row) => ({ claim: row.claim, citation: row.final, status: row.status })),
      };
      this.audited = audit;
      return audit;
    }
    throw Error('Unknown research operation ' + op);
  }
  private memory() {
    return { question: this.options.question, plan: structuredClone(this.plan), complete: [...this.completed] };
  }
}
/** Conservative local entailment check: every factual token must occur in one
 * cited paragraph. It cannot establish arbitrary natural-language entailment. */
export function supports(claim: string, paragraph: string) {
  const terms = (s: string) =>
    (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(
      (x) => !['the', 'a', 'an', 'in', 'on', 'as', 'is', 'was', 'of', 'to', 'according'].includes(x),
    );
  const words = new Set(terms(paragraph));
  return terms(claim).every((word) => words.has(word));
}
export function json(value: unknown): Json {
  return JSON.parse(JSON.stringify(value)) as Json;
}
