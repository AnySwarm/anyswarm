import { defineSwarm, type Agent, type Json, type ObservationCursor } from '@anyswarm/core/build';
import type { ManagedDefinition } from '@anyswarm/core/adapters';
import { initial, request } from '../../common.js';
import { operation, type Trial } from '../../live/trial.js';
import { ScaleMASStore, scaleMASOps, type StoreOptions } from './store.js';

export const scaleMASInstructions = `You are one of several symmetric investigators. All investigators have the same prompt, tools and authority. Choose useful unfinished work yourself. Search completed work before duplicating it. Read task resources with inspect_resource. Publish completed findings with publish_message; every reference must already exist and your rationale must name it and explain its use. Use search_datastore and visit_messages to discover, inspect and build on others' work. Publications are immutable and anonymous. A result shown by search or visit contains no author or ranking scores. Cross-check contradictory claims and preserve the attribution of every source. Your final response must be JSON with subtask, artifact, rationale and references, containing your answer and its evidence chain. Maximum 32 references and 256 lexical tokens across subtask plus artifact per publication. Search returns at most eight messages; visit accepts at most eight addresses. Tool actions, including rejected calls, count toward your 250 action allowance. Never send direct messages, assign roles or wait for an assigned predecessor.`;
export const scaleMASTools = [
  operation('knowledge', 'publish_message', 'Append completed work. Address is assigned by the datastore.', {
    subtask: { type: 'string' },
    artifact: { type: 'string' },
    rationale: { type: 'string' },
    references: { type: 'array', items: { type: 'string' }, maxItems: 32 },
  }),
  operation('knowledge', 'search_datastore', 'Search anonymous completed work by its content.', {
    query: { type: 'string' },
  }),
  operation('knowledge', 'visit_messages', 'Read up to eight addresses and their reference links.', {
    addresses: { type: 'array', items: { type: 'string' }, maxItems: 8 },
  }),
  operation('resources', 'inspect_resource', 'Read a task resource by its published address.', {
    address: { type: 'string' },
  }),
];
export interface ScaleMASProgramOptions extends StoreOptions {
  prompt: string;
  autoSteps?: boolean;
  memberPrompts?: Record<string, string>;
  onMember?: (name: string, agent: Agent) => void;
}

/** Deployment-neutral trial. Choose profile backend, model, effort and execution
 * environment independently, using sessionProfile or another public Executor.
 * One group step is completed after each activation settles. Continuous custom
 * harnesses can call store.step at their declared group barrier instead. */
export function scaleMASTrial(options: ScaleMASProgramOptions): Trial & { store: ScaleMASStore } {
  const store = new ScaleMASStore(options);
  const managed: ManagedDefinition = {
    manifest: Object.fromEntries(scaleMASOps.map((op) => [op, { topic: 'state', effect: 'write' as const }])),
    run(tx, action) {
      const actor = names.get(action.subject);
      if (!actor) throw Error('Unknown ScaleMAS principal');
      const reply = store.call(actor, action.op, action.input);
      tx.put(
        'datastore',
        JSON.parse(
          JSON.stringify({ messages: store.messages, actions: store.actions, steps: store.groupStep }),
        ) as Json,
      );
      return reply as Json;
    },
  };
  const names = new Map<string, string>();
  const resources: ManagedDefinition = {
    manifest: { inspect_resource: { topic: 'state', effect: 'write' } },
    run(tx, action): Json {
      const actor = names.get(action.subject);
      if (!actor) throw Error('Unknown resource principal');
      const reply = store.call(actor, 'inspect_resource', action.input);
      tx.put('actions', store.actions);
      return reply as Json;
    },
  };
  let after: ObservationCursor;
  const program = defineSwarm<null>({
    name: 'scalemas-paper-v1',
    async setup(s) {
      const knowledge = await s.mount(
        'knowledge',
        { adapter: 'knowledge', ownership: 'owned', config: {} },
        request('knowledge'),
      );
      const source = await s.mount(
        'resources',
        { adapter: 'resources', ownership: 'owned', config: {} },
        request('resources'),
      );
      const members: { name: string; agent: Agent }[] = [];
      for (const name of options.members) {
        const agent = await s.spawn({ name, profile: 'peer' }, request('join-' + name));
        names.set(agent.id, name);
        members.push({ name, agent });
        options.onMember?.(name, agent);
        await s.bind(agent, knowledge, [{ topic: 'state', ops: scaleMASOps }], initial('knowledge-' + name));
        await s.bind(agent, source, [{ topic: 'state', ops: ['inspect_resource'] }], initial('resources-' + name));
      }
      after = (await s.snapshot()).cursor;
      for (const { name, agent } of members)
        await s.activate(agent, options.memberPrompts?.[name] ?? options.prompt, request('start-' + name));
    },
    async controller(c) {
      let settled = 0;
      for await (const fact of c.watch(c.run, { after, signal: c.signal })) {
        if (fact.kind === 'activation.failed') throw Error('ScaleMAS member failed');
        if (fact.kind === 'activation.settled') {
          if (options.autoSteps !== false) store.step();
          if (++settled === options.members.length)
            return c.finish({ messages: store.messages.length, steps: store.groupStep }, request('complete'));
        }
      }
    },
  });
  return {
    program,
    store,
    managed: { knowledge: managed, resources },
    roles: { peer: { workspace: 'tools-only', instructions: scaleMASInstructions, tools: scaleMASTools } },
    limits: {
      maxMembers: options.members.length,
      maxConcurrent: options.members.length,
      maxActivations: options.members.length,
      maxQueue: options.members.length,
      maxSubscriptions: 0,
      maxRedeliveries: 0,
    },
  };
}
