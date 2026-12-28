import { randomUUID } from 'node:crypto';
import { defineSwarm, type Agent, type Medium, type Json } from '@anyswarm/core/build';
import { type ManagedDefinition } from '@anyswarm/core/adapters';
import { createKnowledgeMedium, knowledgeOps, type KnowledgeEntry } from '../scalemas.js';
import { initial, invalid, object, request, text } from '../common.js';
import { material, sourceMaterials, targetRevision } from './materials.js';
import { operation, type Trial } from './trial.js';

export const knowledgeClock = 500_000;
export const knowledgeHalfLife = 60_000;
export const knowledgeSeed: readonly KnowledgeEntry[] = Array.from({ length: 10 }, (_, i) => ({
  id: 'source-note-' + i,
  text: ['durable recovery fixed topology controller', 'durable recovery model Codex replay',
    'recovery source methods and source revisions', 'recovery execution identity and stopped writer',
    'durable source planning restrictions', 'recovery directory version compatibility',
    'durable source external operation receipts', 'recovery model side effects',
    'source recovery autonomous program lifecycle', 'durable source subscriptions and delegation'][i],
  refs: [], publishedAt: knowledgeClock,
}));

export type RecoveryField = 'fixedTopologyResumes' | 'controllerResumes' | 'nonRecoverableExecutorResumes' | 'codexTurnReplays';
export interface SourceBasis { sourceId: string; quote: string }
export interface FindingUse { id: string; receipt: string; field: RecoveryField; value: boolean; support: SourceBasis[] }
export interface FindingClaim { field: RecoveryField; value: boolean; basis: SourceBasis[]; uses: FindingUse[] }
export interface FindingDocument { claims: FindingClaim[]; assessment?: {
  fixedTopologyResumes: boolean; controllerResumes: boolean; codexTurnReplays: boolean;
  sourceLocations: string[]; checks: {durable:boolean;controller:boolean;planOk:boolean}[];
} }
export type ReadFinding = KnowledgeEntry & { receipt?: string };

/** Receipts are publication-scoped and anonymous; only corpus reads reveal them. */
function findingMedium(): ManagedDefinition {
  const base = createKnowledgeMedium({ now: () => knowledgeClock, halfLifeMs: knowledgeHalfLife });
  return { manifest: base.manifest, run(tx, action) {
    if (action.op === 'publish') {
      const data = object(action.input);
      const id = text(data.id, 64);
      if (!id.startsWith('source-note-')) {
        let doc: FindingDocument;
        try { doc = JSON.parse(text(data.text)) as FindingDocument; } catch { return invalid('INVALID'); }
        if (!Array.isArray(doc.claims) || !doc.claims.length) return invalid('INVALID');
        for (const claim of doc.claims) {
          if (!Array.isArray(claim.uses)) return invalid('INVALID');
          for (const use of claim.uses) if (typeof use.id !== 'string' || typeof use.receipt !== 'string' ||
            !use.receipt || tx.get('receipt:' + use.id) !== use.receipt) return invalid('DENIED');
        }
      }
      const entry = base.run(tx, action);
      if (!id.startsWith('source-note-')) tx.put('receipt:' + id, randomUUID());
      return entry;
    }
    const entries = base.run(tx, action) as unknown as KnowledgeEntry[];
    return entries.map(entry => {
      const receipt = tx.get('receipt:' + entry.id);
      return receipt ? { ...entry, receipt } : entry;
    }) as unknown as Json;
  } };
}

const sources: ManagedDefinition = {
  manifest: { inspect: { topic: 'state', effect: 'read' } },
  run(_tx, { input }) {
    const id = text(object(input).id, 64);
    const source = sourceMaterials.find(s => s.id === id && !s.id.includes('legacy'));
    if (!source) return invalid('INVALID');
    return material(id);
  },
};

export function knowledgeTrial(): Trial {
  const members: Agent[] = [];
  let knowledge: Medium;
  let source: Medium;
  const prompts = [
    'Investigate fixedTopologyResumes for a fixed-topology autonomous Program. Inspect guide-recovery for the supported topology and search the corpus. Publish finding-1 with that structured claim and its source basis. Do not write the final assessment.',
    'Investigate controllerResumes and nonRecoverableExecutorResumes. Inspect host-plan for the Controller guard and recovery-eligibility for the Executor condition and publish finding-2. Also carry the fixedTopologyResumes claim from finding-1 using its actual read receipt and exact support. Cite the predecessor in refs.',
    'Investigate codexTurnReplays. Inspect codex-replay for its Executor setting, read finding-2, and use its nonRecoverableExecutorResumes claim as a premise for your Codex conclusion. Publish finding-3 with the exact predecessor receipt, field, value and support, citing finding-2.',
    'Read finding-2 and finding-3 through search/visit. Look up each source ID to obtain its exact repository path. Publish summary with carried claims fixedTopologyResumes, controllerResumes and codexTurnReplays, citing both predecessors. Its document must also contain assessment: {fixedTopologyResumes:boolean,controllerResumes:boolean,codexTurnReplays:boolean,sourceLocations:string[],checks:{durable:boolean,controller:boolean,planOk:boolean}[]}. Derive booleans, the complete source-path union and two durable plan checks (one autonomous, one Controller) from the supported claims. Do not add unsupported conclusions.'
  ];
  const program = defineSwarm<null>({
    name: 'knowledge-recovery-assessment',
    async setup(s) {
      knowledge = await s.mount('knowledge', { adapter: 'knowledge', ownership: 'owned', config: {} }, request('knowledge'));
      source = await s.mount('sources', { adapter: 'sources', ownership: 'owned', config: {} }, request('sources'));
      for (const note of knowledgeSeed) await s.invoke(knowledge, 'publish', {
        id: note.id, text: note.text, refs: [],
      }, request('seed-' + note.id));
      const a = await s.spawn({ name: 'researcher-1', profile: 'researcher' }, request('member-1'));
      members.push(a);
      await s.bind(a, knowledge, [{ topic: 'state', ops: knowledgeOps }], initial('knowledge-1'));
      await s.bind(a, source, [{ topic: 'state', ops: ['inspect'] }], initial('source-1'));
      await s.activate(a, prompts[0], request('start-1'));
    },
    async controller(c) {
      const { cursor } = await c.snapshot();
      let stage = 0;
      for await (const fact of c.watch(c.run, { after: cursor, signal: c.signal })) {
        if (fact.kind === 'activation.failed') throw Error('Knowledge member failed');
        if (fact.kind !== 'activation.settled') continue;
        const retired = await c.stop(members[stage], request('retire-' + stage));
        if (retired.execution !== 'stopped' || retired.status !== 'confirmed') throw Error('Previous member has not stopped');
        if (++stage === 4) return c.finish({ kind: 'knowledge', members: 4 }, request('done'));
        const a = await c.spawn({ name: 'researcher-' + (stage + 1), profile: 'researcher' }, request('member-' + (stage + 1)));
        members.push(a);
        await c.bind(a, knowledge, [{ topic: 'state', ops: knowledgeOps }], initial('knowledge-' + (stage + 1)));
        await c.bind(a, source, [{ topic: 'state', ops: ['inspect'] }], initial('source-' + (stage + 1)));
        await c.activate(a, prompts[stage], request('start-' + (stage + 1)));
      }
    },
  });
  return {
    program, managed: { knowledge: findingMedium(), sources },
    roles: { researcher: { workspace: 'tools-only', instructions:
      'You are one autonomous researcher in a sequence of fresh contexts. Investigate the supplied AnySwarm SDK revision ' + targetRevision + '. The knowledge Medium hides contributor identities. Use its search, visit and publish operations to preserve and reuse work. The public sources are host-plan, recovery-eligibility, codex-replay, guide-recovery and root-current. All relevant evidence is available through tools. Do not infer unsupported distributed or billing guarantees. End your turn only after publishing the requested contribution. Publication text must be JSON {claims:[{field,value,basis:[{sourceId,quote}],uses:[{id,receipt,field,value,support:[{sourceId,quote}]}]}],assessment?:object}. Fields are fixedTopologyResumes, controllerResumes, nonRecoverableExecutorResumes, codexTurnReplays. basis contains decisive exact quotes from pinned sources you personally inspected. A carried claim has empty basis and uses the same field/value from an earlier entry. The Codex claim uses its own source basis plus the nonRecoverableExecutorResumes premise. support in each use must be the exact deduplicated source basis transitively supporting that predecessor claim, not prose. Read receipts appear only on search/visit results; they are opaque and must not be invented. Every use must have a matching refs entry with a useful reason. JSON may contain only claims and, for summary, assessment. Each claim contains only field,value,basis,uses. Give one compact literal quote for each direct claim. Include the complete decisive condition or assignment. Use empty arrays for absent basis or uses. Keep each publication under 4096 characters.',
      tools: [
        operation('knowledge', 'publish', 'Publish an immutable anonymous structured finding; text is the JSON document specified in instructions. References correspond exactly to used predecessors.', {
          id: { type: 'string' }, text: { type: 'string' }, refs: { type: 'array', maxItems: 8,
            items: { type: 'object', properties: { id: { type: 'string' }, reason: { type: 'string' } }, required: ['id', 'reason'], additionalProperties: false } },
        }),
        operation('knowledge', 'search', 'Search the accumulated corpus. Read at most eight hits per call.', {
          query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 8 },
        }),
        operation('knowledge', 'visit', 'Read an entry or traverse its outgoing or incoming references, up to eight entries.', {
          id: { type: 'string' }, direction: { type: 'string', enum: ['self', 'outgoing', 'incoming'] },
          limit: { type: 'integer', minimum: 1, maximum: 8 },
        }),
        operation('sources', 'inspect', 'Read a pinned public SDK source excerpt with revision, path and line numbers.', { id: { type: 'string' } }),
      ],
    } },
    limits: { maxMembers: 1, maxConcurrent: 1, maxActivations: 4, maxQueue: 1, maxSubscriptions: 0, maxRedeliveries: 0 },
  };
}
