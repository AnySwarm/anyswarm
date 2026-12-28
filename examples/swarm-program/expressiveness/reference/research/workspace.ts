import { managedState, type ManagedWrite } from '@anyswarm/core/adapters';
import type { Json } from '@anyswarm/core/build';

export type Citation = { source: string; paragraph: number };
export type ResearchOptions = {
  question: string;
  documents: Record<string, string[]>;
  lead?: string;
  unavailableSources?: string[];
  requiredSources?: string[];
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
  submit: { claims: Claim[]; missingSources?: string[] };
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
      if (
        Array.isArray(value.claims) &&
        value.claims.length > 0 &&
        value.claims.every(claim) &&
        (value.missingSources === undefined || strings(value.missingSources))
      )
        return {
          op,
          data: { claims: value.claims, missingSources: value.missingSources as string[] | undefined },
        };
      return;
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
          (v) =>
            record(v) && text(v.view) && text(v.source) && (v.objective === undefined || text(v.objective)),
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
  private state = managedState({
    children: new Map<string, { issuer: string; active: boolean }>(),
    allocations: {} as Record<string, string>,
    contracts: new Map<string, Record<string, unknown>>(),
    discoveries: [] as Discovery[],
    calls: [] as { actor: string; op: string; input: unknown; value: unknown }[],
    plan: [] as ResearchPlan[],
    completed: [] as string[],
    report: undefined as Claim[] | undefined,
    audited: undefined as Reply | undefined,
    final: undefined as unknown,
    finalTurn: undefined as string | undefined,
    missingSources: [] as string[],
    draftVersion: 0,
  });
  get draftVersion() {
    return this.state.value.draftVersion;
  }
  get children() {
    return this.state.value.children;
  }
  get allocations() {
    return this.state.value.allocations;
  }
  get contracts() {
    return this.state.value.contracts;
  }
  get discoveries() {
    return this.state.value.discoveries;
  }
  get calls() {
    return this.state.value.calls;
  }
  get plan() {
    return this.state.value.plan;
  }
  set plan(value: ResearchPlan[]) {
    this.state.value.plan = value;
  }
  get completed() {
    return this.state.value.completed;
  }
  get report() {
    return this.state.value.report;
  }
  set report(value: Claim[] | undefined) {
    this.state.value.report = value;
  }
  get audited() {
    return this.state.value.audited;
  }
  set audited(value: Reply | undefined) {
    this.state.value.audited = value;
  }
  get final() {
    return this.state.value.final;
  }
  set final(value: unknown) {
    this.state.value.final = value;
  }
  get finalTurn() { return this.state.value.finalTurn; }
  /** Build on an isolated draft. The public facade changes only after COMMIT. */
  transact(tx: ManagedWrite, actor: string, op: string, input: unknown, turn?: string) {
    const draft = new ResearchWorkspace(this.options);
    draft.state = managedState(structuredClone(this.state.value));
    const value = draft.call(actor, op, input);
    if (op === 'finish' && value.status === 'complete') draft.state.value.finalTurn = turn;
    tx.put(
      'workspace',
      json({
        plan: draft.plan,
        allocations: draft.allocations,
        findings: draft.discoveries,
        report: draft.report ?? [],
        audited: draft.audited ?? {},
        final: draft.final ?? null,
        finalTurn: draft.finalTurn ?? null,
        missingSources: draft.state.value.missingSources,
        draftVersion: draft.draftVersion,
      }),
    );
    this.state.stage(tx, draft.state.value);
    return value;
  }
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
      this.state.value.draftVersion++;
      this.report = structuredClone(data.claims);
      this.state.value.missingSources = [...(data.missingSources ?? [])];
      this.audited = undefined;
      this.final = undefined;
      this.state.value.finalTurn = undefined;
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
      const missing = (this.options.requiredSources ?? []).filter(
        (source) => !this.completed.includes(source),
      );
      if (JSON.stringify([...missing].sort()) !== JSON.stringify([...this.state.value.missingSources].sort()))
        return { status: 'rejected', code: 'MISSING_EVIDENCE' };
      let answer = this.audited.finalReport
        .map(
          (row: { claim: string; citation: Citation; status: string }) =>
            `[${row.status}] ${JSON.stringify(row.claim)} [source=${JSON.stringify(row.citation.source)}, paragraph=${row.citation.paragraph}]`,
        )
        .join('\n');
      if (missing.length) answer += '\n[uncertain] Missing required sources: ' + missing.join(', ');
      if (data.answer !== undefined && data.answer !== answer)
        return { status: 'rejected', code: 'AUDIT_MISMATCH' };
      this.final = {
        answer,
        audit: structuredClone(this.audited),
        ...(this.options.requiredSources
          ? {
              status: missing.length ? 'uncertain' : 'complete',
              missing,
              supportedSources: [...this.completed],
            }
          : {}),
      };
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
    if (command.op === 'findings')
      return {
        findings: structuredClone(this.discoveries),
        unavailable: this.calls
          .filter((row) => row.op === 'source' && (row.value as Reply).status === 'failed')
          .map((row) => (row.input as { source: string }).source),
      };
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
        finalReport: citationAudit.map((row) => ({
          claim: row.claim,
          citation: row.final,
          status: row.status,
        })),
      };
      this.audited = audit;
      return audit;
    }
    return { status: 'rejected', code: 'INVALID_COMMAND' };
  }
  private memory() {
    return {
      question: this.options.question,
      plan: structuredClone(this.plan),
      complete: [...this.completed],
    };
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
