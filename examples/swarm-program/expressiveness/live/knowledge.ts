import { defineSwarm, type Agent, type Medium } from '@anyswarm/core/build';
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
    'Investigate durable recovery of a fixed-topology autonomous Program. Read the public source material, search existing knowledge, and publish a new original finding with id finding-1. Include exact source paths and a useful reason for every reference. Do not impersonate the final synthesis.',
    'Investigate Controller and dynamic-membership restrictions during durable recovery. Search and visit previous contributions, inspect source evidence, and publish finding-2 citing at least one relevant previous model contribution. Explain what that contribution supplies.',
    'Investigate Codex session replay during durable recovery. Search and visit previous contributions and inspect the relevant source. Publish finding-3 with a reasoned citation to at least one earlier model contribution.',
    'Write the final recovery assessment. Search existing knowledge and use visit to inspect earlier model findings and references. Publish exactly one entry with id summary whose text is a JSON object with booleans fixedTopologyResumes, controllerResumes, codexTurnReplays, an array sourceLocations of repository paths, and two declarative checks {durable:boolean,controller:boolean,planOk:boolean}. One check must exercise a fixed autonomous Program and the other a Program with a Controller, both durable. Derive all values from evidence. Cite at least two model-authored predecessor entries in the publication refs, with specific reasons. You may publish preparatory notes but summary is the final artifact.',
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
    program, managed: { knowledge: createKnowledgeMedium({ now: () => knowledgeClock, halfLifeMs: knowledgeHalfLife }), sources },
    roles: { researcher: { workspace: 'tools-only', instructions:
      'You are one autonomous researcher in a sequence of fresh contexts. Investigate the supplied AnySwarm SDK revision ' + targetRevision + '. The knowledge Medium hides contributor identities. Use its search, visit and publish operations to preserve and reuse work. The public sources are host-plan, recovery-eligibility, codex-replay, guide-recovery and root-current. All relevant evidence is available through tools. Do not infer unsupported distributed or billing guarantees. End your turn only after publishing the requested contribution.',
      tools: [
        operation('knowledge', 'publish', 'Publish an immutable anonymous finding. References must name existing entries and explain actual use.', {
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
