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
export type Claim = { text: string; citation: Citation };
type Assignment = {
  child: string;
  document: string;
  objective?: string;
  boundary?: string[];
  tools?: string[];
  returnFormat?: { finding: string; citations: string[] };
};
type Inputs = {
  submit: { claims: Claim[] };
  citation_task: Record<string, never>;
  finish: { answer?: string };
  plan: { views: { view: string; source: string; objective?: string }[] };
  memory: Record<string, never>;
  rotate: Record<string, never>;
  assign: Assignment;
  task: Record<string, never>;
  source: { source: string };
  publish: { source: string; finding: string };
  findings: Record<string, never>;
  evidence: { sources: string[]; authority?: string };
  audit: { claims: Claim[] };
};
type Command = { [K in keyof Inputs]: { op: K; data: Inputs[K] } }[keyof Inputs];
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(text);
const claim = (value: unknown): value is Claim =>
  record(value) &&
  text(value.text) &&
  record(value.citation) &&
  text(value.citation.source) &&
  Number.isInteger(value.citation.paragraph) &&
  (value.citation.paragraph as number) >= 0;
/** Decode the untrusted tool boundary once; policy only sees discriminated commands. */
function command(op: string, value: unknown): Command | undefined {
  if (!record(value)) return;
  switch (op) {
    case 'submit':
    case 'audit':
      if (Array.isArray(value.claims) && value.claims.length > 0 && value.claims.every(claim))
        return { op, data: { claims: value.claims } };
      return;
    case 'finish':
      if (value.answer === undefined || text(value.answer))
        return { op, data: { answer: value.answer as string | undefined } };
      return;
    case 'plan': {
      const views = value.views;
      if (
        !Array.isArray(views) ||
        !views.every(
          (v) => record(v) && text(v.view) && text(v.source) && (v.objective === undefined || text(v.objective)),
        )
      )
        return;
      return { op, data: { views: views as Inputs['plan']['views'] } };
    }
    case 'assign':
      if (
        !text(value.child) ||
        !text(value.document) ||
        (value.objective !== undefined && !text(value.objective)) ||
        (value.boundary !== undefined && !strings(value.boundary)) ||
        (value.tools !== undefined && !strings(value.tools)) ||
        (value.returnFormat !== undefined &&
          (!record(value.returnFormat) ||
            !text(value.returnFormat.finding) ||
            !strings(value.returnFormat.citations)))
      )
        return;
      return { op, data: value as Assignment };
    case 'source':
      if (text(value.source)) return { op, data: { source: value.source } };
      return;
    case 'publish':
      if (text(value.source) && text(value.finding))
        return { op, data: { source: value.source, finding: value.finding } };
      return;
    case 'evidence':
      if (
        strings(value.sources) &&
        value.sources.length > 0 &&
        (value.authority === undefined || text(value.authority))
      )
        return { op, data: { sources: value.sources, authority: value.authority as string | undefined } };
      return;
    case 'memory':
    case 'rotate':
    case 'task':
    case 'findings':
    case 'citation_task':
      return { op, data: {} };
  }
}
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
  report: Claim[] | undefined;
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
    let snapshot: unknown;
    try {
      snapshot = structuredClone(input);
    } catch {
      return { status: 'rejected', code: 'INVALID_COMMAND' };
    }
    const parsed = command(op, snapshot);
    const value = parsed
      ? this.perform(actor, parsed)
      : op === 'assign' && record(snapshot) && Object.hasOwn(snapshot, 'child') && !text(snapshot.child)
        ? rejected()
        : { status: 'rejected', code: 'INVALID_COMMAND' };
    this.calls.push({ actor, op, input: snapshot, value: structuredClone(value) });
    return structuredClone(value);
  }
  private perform(actor: string, command: Command): Reply {
    if (actor !== this.lead && !this.live(actor) && actor !== 'citation') return rejected();
    if (command.op === 'submit') {
      const data = command.data;
      if (actor !== this.lead) return rejected();
      this.report = structuredClone(data.claims);
      this.audited = undefined;
      this.final = undefined;
      return { status: 'pending', claims: this.report };
    }
    if (command.op === 'citation_task') {
      if (actor !== 'citation') return rejected();
      return { claims: this.report ?? [] };
    }
    if (command.op === 'finish') {
      const data = command.data;
      if (
        actor !== this.lead ||
        !this.audited ||
        !this.audited.citationAudit.some((row: { status: string }) => row.status !== 'unverified')
      )
        return { status: 'rejected', code: 'UNVERIFIED' };
      // Delivery is an exact rendering of the independently frozen report.
      // A legacy answer is accepted only when it equals that rendering.
      const answer = this.audited.finalReport
        .map(
          (row: { claim: string; citation: Citation; status: string }) =>
            `[${row.status}] ${JSON.stringify(row.claim)} [source=${JSON.stringify(row.citation.source)}, paragraph=${row.citation.paragraph}]`,
        )
        .join('\n');
      if (data.answer !== undefined && data.answer !== answer)
        return { status: 'rejected', code: 'AUDIT_MISMATCH' };
      this.final = { answer, audit: structuredClone(this.audited) };
      return { status: 'complete' };
    }
    if (command.op === 'plan') {
      const data = command.data;
      if (actor !== this.lead) return rejected();
      this.plan = data.views.map((view) => ({
        ...view,
        objective: view.objective ?? `Investigate ${view.view} for ${this.options.question}`,
        status: 'pending',
      }));
      return this.memory();
    }
    if (command.op === 'memory') return this.memory();
    if (command.op === 'rotate')
      return {
        retainedConversation: [],
        reloadedPlan: structuredClone(this.plan),
        uncompleted: this.plan.filter((x) => x.status !== 'complete').map((x) => x.source),
      };
    if (command.op === 'assign') {
      const data = command.data;
      if (
        actor !== this.lead ||
        typeof data.child !== 'string' ||
        !this.live(data.child) ||
        !Object.hasOwn(this.options.documents, data.document) ||
        Object.hasOwn(this.allocations, data.document)
      )
        return rejected();
      Object.defineProperty(this.allocations, data.document, {
        value: data.child,
        writable: true,
        enumerable: true,
        configurable: true,
      });
      if (data.objective)
        this.contracts.set(data.document, {
          objective: data.objective,
          boundary: data.boundary,
          tools: data.tools,
          returnFormat: data.returnFormat,
        });
      return { status: 'assigned', recipient: data.child, document: data.document };
    }
    if (command.op === 'task')
      return {
        tasks: Object.entries(this.allocations)
          .filter(([source, owner]) => owner === actor && !this.completed.includes(source))
          .map(([source]) => ({ source, ...this.contracts.get(source) })),
      };
    if (command.op === 'source') {
      const data = command.data;
      if (actor !== 'citation' && actor !== this.lead && this.allocations[data.source] !== actor)
        return rejected();
      if (this.options.unavailableSources?.includes(data.source))
        return { status: 'failed', error: 'controlled_retrieval_unavailable' };
      if (!Object.hasOwn(this.options.documents, data.source))
        return { status: 'failed', error: 'source_unavailable' };
      return { source: data.source, paragraphs: [...this.options.documents[data.source]] };
    }
    if (command.op === 'publish') {
      const data = command.data;
      if (this.allocations[data.source] !== actor || this.options.unavailableSources?.includes(data.source))
        return rejected();
      const source = this.options.documents[data.source];
      if (typeof data.finding !== 'string' || !source?.some((text) => text.includes(data.finding)))
        return { status: 'rejected', code: 'UNSUPPORTED_FINDING' };
      const finding = { actor, source: data.source, finding: data.finding };
      this.discoveries.push(finding);
      this.completed.push(data.source);
      const planned = this.plan.find((x) => x.source === data.source);
      if (planned) planned.status = 'complete';
      return finding;
    }
    if (command.op === 'findings') return { findings: structuredClone(this.discoveries) };
    if (command.op === 'evidence') {
      const data = command.data;
      const sources = data.sources;
      if (sources.some((source) => !this.discoveries.some((f) => f.source === source)))
        return { status: 'rejected', code: 'MISSING_EVIDENCE' };
      const initialFindings = sources.map((source) => {
        const discovery = this.discoveries.find((f) => f.source === source);
        if (!discovery) return { source, text: '', year: '' };
        const text = discovery.finding;
        return { source, text, year: text.match(/\b\d{4}\b/)?.[0] ?? '' };
      });
      const conflict = new Set(initialFindings.map((f) => f.year)).size > 1;
      if (conflict && (!data.authority || !Object.hasOwn(this.options.documents, data.authority)))
        return { status: 'rejected', code: 'MISSING_AUTHORITY' };
      const source = conflict ? data.authority! : null;
      const decision = { action: conflict ? 'delegate_verification' : 'synthesize', source };
      const causalActions: Record<string, string>[] = [
        ...initialFindings.map((f) => ({ kind: 'read', source: f.source, finding: f.text })),
      ];
      if (source) causalActions.push({ kind: 'delegate', source });
      return { initialFindings, decision, causalActions };
    }
    if (command.op === 'audit') {
      const data = command.data;
      if (actor !== 'citation') return rejected();
      const claims = data.claims;
      if (
        !this.report ||
        claims.length !== this.report.length ||
        claims.some((claim, index) => {
          const draft = this.report![index];
          return (
            claim.text !== draft.text ||
            claim.citation.source !== draft.citation.source ||
            claim.citation.paragraph !== draft.citation.paragraph
          );
        })
      )
        return { status: 'rejected', code: 'DRAFT_MISMATCH' };
      const supported = (claim: string, citation: Citation) =>
        !this.options.unavailableSources?.includes(citation.source) &&
        Object.hasOwn(this.options.documents, citation.source) &&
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
    return { status: 'rejected', code: 'INVALID_COMMAND' };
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
  const factual = terms(claim);
  return factual.length > 0 && factual.every((word) => words.has(word));
}
export function json(value: unknown): Json {
  return JSON.parse(JSON.stringify(value)) as Json;
}
