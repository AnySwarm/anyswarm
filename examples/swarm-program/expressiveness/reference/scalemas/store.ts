import { managedState, type ManagedWrite } from '@anyswarm/core/adapters';
import type { Json } from '@anyswarm/core/build';

/** ScaleMAS paper-v1 policy. No member identity or test observer is projected into model DTOs. */
export interface Publication {
  subtask: string;
  artifact: string;
  rationale: string;
  references: string[];
}
export interface Resource {
  address: string;
  text: string;
}
export interface StoredMessage extends Publication {
  address: string;
  author: string;
  weight: number;
}
export type Reply = Record<string, unknown>;
export const scaleMASOps = ['publish_message', 'search_datastore', 'visit_messages'] as const;
export const lexicalTokens = (text: string) =>
  text.normalize('NFC').match(/[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
const words = (text: string): string[] =>
  text
    .normalize('NFC')
    .toLowerCase()
    .match(/[\p{L}\p{N}_]+/gu) ?? [];

/** Additive ranking uses only positive-relevance candidates, with stable admission-order ties. */
export function rankMessages(
  relevance: readonly number[],
  weights: readonly number[],
  addresses: readonly string[],
) {
  if (relevance.length !== weights.length || weights.length !== addresses.length)
    throw Error('ranking vector lengths differ');
  const maximum = Math.max(0, ...relevance);
  return addresses
    .map((address, index) => ({
      address,
      score: maximum ? weights[index] + relevance[index] / maximum : 0,
      index,
    }))
    .filter((_, i) => relevance[i] > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 8)
    .map(({ address, score }) => ({ address, score }));
}
export function bm25(query: string, messages: readonly Publication[]) {
  const corpus = messages.map((message) => words(message.subtask + '\n' + message.artifact));
  const average = corpus.reduce((sum, doc) => sum + doc.length, 0) / (corpus.length || 1);
  return corpus.map((doc) =>
    [...new Set(words(query))].reduce((score, term) => {
      const frequency = doc.filter((word) => word === term).length;
      if (!frequency) return score;
      const df = corpus.filter((document) => document.includes(term)).length;
      const idf = Math.log(1 + (corpus.length - df + 0.5) / (df + 0.5));
      return (
        score + (idf * frequency * 2.5) / (frequency + 1.5 * (0.25 + (0.75 * doc.length) / (average || 1)))
      );
    }, 0),
  );
}
export interface StoreOptions {
  members: readonly string[];
  resources: readonly Resource[];
  initialActions?: Record<string, number>;
  initialStep?: number;
}

/** A deployment-owned append-only datastore, shared by symmetric members. Actions
 * are admitted and counted before validation. An invalid publication never mutates
 * messages or citation scores. Logical steps are explicit and independent of time. */
type StoreState = {
  messages: StoredMessage[];
  actions: Record<string, number>;
  active: Set<string>;
  groupStep: number;
  trace: { actor: string; op: string; input: unknown; reply: Reply }[];
};

export class ScaleMASStore {
  readonly resources: Map<string, string>;
  readonly #state: ReturnType<typeof managedState<StoreState>>;
  constructor(options: StoreOptions) {
    this.resources = new Map(options.resources.map((resource) => [resource.address, resource.text]));
    this.#state = managedState<StoreState>({
      messages: [],
      actions: Object.fromEntries(
        options.members.map((member) => [member, options.initialActions?.[member] ?? 0]),
      ),
      active: new Set(options.members),
      groupStep: options.initialStep ?? 0,
      trace: [],
    });
  }
  get messages() {
    return this.#state.value.messages;
  }
  get actions() {
    return this.#state.value.actions;
  }
  get active() {
    return this.#state.value.active;
  }
  get trace() {
    return this.#state.value.trace;
  }
  get groupStep() {
    return this.#state.value.groupStep;
  }
  set groupStep(value: number) {
    this.#state.value.groupStep = value;
  }

  /** Each managed call evaluates a private draft. The Media publishes its mirror
   * only after the per-message records, action counters and receipt commit. */
  transact(tx: ManagedWrite, actor: string, op: string, input: unknown): Reply {
    const draft = new ScaleMASStore({
      members: [...this.active],
      resources: [...this.resources].map(([address, text]) => ({ address, text })),
    });
    Object.assign(draft.#state.value, structuredClone(this.#state.value));
    const reply = draft.call(actor, op, input);
    // A growing history is represented by bounded records. The metadata never
    // contains the complete history; a failed write cannot publish the draft.
    const persist = (key: string, value: Json) => {
      if (JSON.stringify(tx.get(key)) !== JSON.stringify(value)) tx.put(key, value);
    };
    persist('metadata', { count: draft.messages.length, steps: draft.groupStep });
    for (const [member, count] of Object.entries(draft.actions)) persist('actions-' + member, count);
    for (const message of draft.messages) persist(message.address, message as unknown as Json);
    this.#state.stage(tx, draft.#state.value);
    return reply;
  }
  private dto(message: StoredMessage) {
    const { address, subtask, artifact, rationale, references } = message;
    return {
      address,
      subtask,
      artifact,
      rationale,
      references: [...references],
      referencedBy: this.messages
        .filter((candidate) => candidate.references.includes(address))
        .slice(-8)
        .map((candidate) => candidate.address),
    };
  }
  call(actor: string, op: string, input: unknown): Reply {
    const reply = this.admit(actor, op, input);
    this.trace.push(structuredClone({ actor, op, input, reply }));
    return reply;
  }
  private admit(actor: string, op: string, input: unknown): Reply {
    if (!this.active.has(actor)) return { status: 'rejected', code: 'LIMIT' };
    if (this.groupStep >= 250) return { status: 'rejected', code: 'LIMIT' };
    if ((this.actions[actor] ?? 0) >= 250) return { status: 'rejected', code: 'LIMIT' };
    this.actions[actor] = (this.actions[actor] ?? 0) + 1;
    if (!input || typeof input !== 'object' || Array.isArray(input))
      return { status: 'rejected', code: 'INVALID_INPUT' };
    const data = input as Record<string, unknown>;
    if (op === 'inspect_resource') {
      const address = data.address;
      return typeof address === 'string' && this.resources.has(address)
        ? { address, text: this.resources.get(address)! }
        : {
            status: 'rejected',
            code: 'INVALID_REFERENCE',
            reference: typeof address === 'string' ? address : '',
          };
    }
    if (op === 'publish_message') {
      if (
        !['subtask', 'artifact', 'rationale'].every(
          (key) => typeof data[key] === 'string' && (data[key] as string).trim(),
        )
      )
        return { status: 'rejected', code: 'INVALID_INPUT' };
      if (!Array.isArray(data.references) || data.references.some((value) => typeof value !== 'string'))
        return { status: 'rejected', code: 'INVALID_REFERENCE' };
      const references = data.references as string[];
      if (references.length > 32) return { status: 'rejected', code: 'REFERENCE_LIMIT' };
      if (lexicalTokens(data.subtask as string).length + lexicalTokens(data.artifact as string).length > 256)
        return { status: 'rejected', code: 'TOKEN_LIMIT' };
      const invalid = [...new Set(references)].filter(
        (address) =>
          !this.resources.has(address) && !this.messages.some((message) => message.address === address),
      );
      if (invalid.length) return { status: 'rejected', code: 'INVALID_REFERENCE', reference: invalid[0] };
      const missing = [...new Set(references)].filter((address) => {
        const escaped = address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const named = new RegExp('(^|[^\\p{L}\\p{N}_])' + escaped + '(?![\\p{L}\\p{N}_])', 'u');
        return !(data.rationale as string).split(';').some((clause) => {
          const match = named.exec(clause);
          if (!match) return false;
          // This is structural evidence of an explicitly named use, not a truth
          // judgement. Either word order is permitted; another address prefix is not.
          const without = clause.slice(0, match.index) + clause.slice(match.index + match[0].length);
          return /[\p{L}\p{N}]/u.test(without);
        });
      });
      if (missing.length) return { status: 'rejected', code: 'MISSING_RATIONALE', reference: missing[0] };
      const unique = [...new Set(references)];
      const address = 'm' + this.messages.length;
      for (const cited of this.messages)
        if (unique.includes(cited.address)) cited.weight += 0.3 * (1 - cited.weight);
      this.messages.push({
        address,
        subtask: data.subtask as string,
        artifact: data.artifact as string,
        rationale: data.rationale as string,
        references: unique,
        author: actor,
        weight: 0,
      });
      return { status: 'ok', address };
    }
    if (op === 'search_datastore') {
      if (typeof data.query !== 'string') return { status: 'rejected', code: 'INVALID_INPUT' };
      const ranked = rankMessages(
        bm25(data.query, this.messages),
        this.messages.map((message) => message.weight),
        this.messages.map((message) => message.address),
      );
      return {
        status: 'ok',
        messages: ranked.map((hit) =>
          this.dto(this.messages.find((message) => message.address === hit.address)!),
        ),
      };
    }
    if (op === 'visit_messages') {
      if (!Array.isArray(data.addresses) || data.addresses.length > 8)
        return { status: 'rejected', code: 'VISIT_LIMIT' };
      const addresses = data.addresses as string[];
      const missing = addresses.filter(
        (address) => !this.messages.some((message) => message.address === address),
      );
      if (missing.length) return { status: 'rejected', code: 'INVALID_REFERENCE', reference: missing[0] };
      return {
        status: 'ok',
        messages: addresses.map((address) =>
          this.dto(this.messages.find((message) => message.address === address)!),
        ),
      };
    }
    return { status: 'rejected', code: 'INVALID_OPERATION' };
  }
  step() {
    if (this.groupStep >= 250) return;
    this.groupStep++;
    for (const message of this.messages) message.weight *= 0.98;
  }
  leave(actor: string) {
    this.active.delete(actor);
    return { active: [...this.active] };
  }
  observe(subject: 'weights'): number[];
  observe(subject: 'counts'): { messages: number; actions: Record<string, number>; steps: number };
  observe(subject: 'history'): { address: string; artifact: string; author: string }[];
  observe(subject: string): unknown;
  observe(subject: string): unknown {
    if (subject === 'weights') return this.messages.map((message) => message.weight);
    if (subject === 'history')
      return this.messages.map(({ address, artifact, author }) => ({ address, artifact, author }));
    if (subject === 'counts')
      return { messages: this.messages.length, actions: { ...this.actions }, steps: this.groupStep };
    throw Error('Unknown observer subject ' + subject);
  }
  final(answer: Publication) {
    if (
      !answer ||
      !['subtask', 'artifact', 'rationale'].every(
        (key) =>
          typeof answer[key as keyof Publication] === 'string' &&
          String(answer[key as keyof Publication]).trim(),
      )
    )
      return { status: 'rejected', code: 'INVALID_INPUT' };
    if (!Array.isArray(answer.references) || answer.references.some((ref) => typeof ref !== 'string'))
      return { status: 'rejected', code: 'INVALID_REFERENCE' };
    if (answer.references.length > 32) return { status: 'rejected', code: 'REFERENCE_LIMIT' };
    const references = [...new Set(answer.references)];
    const missing = references.filter(
      (address) =>
        !this.messages.some((message) => message.address === address) && !this.resources.has(address),
    );
    if (missing.length) return { status: 'rejected', code: 'INVALID_REFERENCE', reference: missing[0] };
    for (const reference of references) {
      const escaped = reference.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const named = new RegExp('(^|[^\\p{L}\\p{N}_])' + escaped + '(?![\\p{L}\\p{N}_])', 'u');
      const explained = answer.rationale.split(';').some((clause) => {
        const match = named.exec(clause);
        return (
          match &&
          /[\p{L}\p{N}]/u.test(clause.slice(0, match.index) + clause.slice(match.index + match[0].length))
        );
      });
      if (!explained) return { status: 'rejected', code: 'MISSING_RATIONALE', reference };
    }
    return { status: 'submitted', ...structuredClone(answer) };
  }
}

/** Paper history policy: every ten turns rewrite the summary (at most 1,024
 * lexical tokens), retain the most recent three turns verbatim. */
export function summarizeHistory(history: readonly unknown[], modelSummary: string, previousSummary = '') {
  if (history.length < 10) return { summaryInput: null, summary: previousSummary, retained: [...history] };
  if (lexicalTokens(modelSummary).length > 1024) return { status: 'rejected', code: 'SUMMARY_LIMIT' };
  return {
    summaryInput: { previousSummary, turns: history.slice(0, -3) },
    summary: modelSummary,
    retained: history.slice(-3),
  };
}
