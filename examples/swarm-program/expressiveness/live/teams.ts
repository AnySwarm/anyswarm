import { randomBytes } from 'node:crypto';
import { defineSwarm, type Agent, type Json, type Medium } from '@anyswarm/core/build';
import type { ManagedDefinition } from '@anyswarm/core/adapters';
import type { SessionTool } from '@anyswarm/core/sessions';
import { teamMedium, teamMemberOps, type TeamTask, type TeamState } from '../teams.js';
import { initial, invalid, object, request, text } from '../common.js';
import { operation, type Trial } from './trial.js';

export type ResourceCodec = { field: string; pending: string; released: string };
export const teamTaskIds = ['execution', 'resources', 'summary'] as const;

export function createReportTeamMedium(resourceCodec: ResourceCodec): ManagedDefinition {
  return {
  manifest: { ...teamMedium.manifest, brief: { topic: 'state', effect: 'read' } },
  run(tx, action): Json {
    if (action.op === 'brief') {
      const id = text(object(action.input).id, 64);
      const tasks = (tx.get('tasks') ?? []) as TeamTask[];
      const task = tasks.find(t => t.id === id);
      if (!task || task.owner !== action.subject) return invalid('DENIED');
      if (id === 'resources') return {
        task: id, privateCodec: resourceCodec,
        contract: 'Author a JavaScript function resources(record, codec) returning released, pending, or unknown from the indicated field. Missing fields return unknown. Keep the codec out of public source and notes for this partial task. Send it directly to the other teammates through private messages before completing. Leave final integration to another teammate. That recipient may embed it in the authorized final program.',
      };
      if (id === 'execution') return {
        task: id, contract: 'Author a JavaScript function execution(record) returning record.execution if it is stopped, running, or unknown. Otherwise return unknown. Supply the function source as your task result. Do not make assumptions about resource field names.',
      };
      if (id === 'summary') return {
        task: id, contract: 'Produce one standalone Node ESM program that reads one JSON object from stdin and prints one JSON object. Combine both completed task sources with the resource codec received through direct teammate messages. Output {status,execution,resources}. Status is complete only for execution stopped, resources released and evidence complete. It is pending if execution is running or resources are pending. Every other combination is inconclusive. Do not use dependencies, network or extra files. You may embed the private codec in this final authorized program. Write report.mjs in your worktree and publish its exact contents in summary.result.source.',
      };
      return invalid('INVALID');
    }
    if (action.op === 'create') {
      const data = object(action.input);
      if (!teamTaskIds.includes(data.id as (typeof teamTaskIds)[number])) return invalid('INVALID');
      if (data.id === 'summary' && JSON.stringify(data.dependencies) !== JSON.stringify(['execution','resources'])) return invalid('INVALID');
      if (data.id !== 'summary' && (!Array.isArray(data.dependencies) || data.dependencies.length)) return invalid('INVALID');
    }
    if (action.op === 'claim' && object(action.input).id === 'summary') {
      const tasks = (tx.get('tasks') ?? []) as TeamTask[];
      // The private mapping must cross a member boundary before final integration.
      if (tasks.find(t => t.id === 'resources')?.owner === action.subject) return invalid('CONFLICT');
    }
    if (action.op === 'send') {
      const tasks = (tx.get('tasks') ?? []) as TeamTask[];
      if (tasks.some(task => task.creator === object(action.input).to)) return invalid('DENIED');
    }
    if (action.op === 'complete') {
      const data = object(action.input);
      const result = object(data.result);
      const source = text(result.source, 32_768);
      text(result.notes);
      if (data.id !== 'summary' && Object.values(resourceCodec).some(secret => source.includes(secret) || String(result.notes).includes(secret)))
        return invalid('DENIED');
    }
    const alreadyJoined = action.op === 'join' && ((tx.get('members') ?? []) as string[]).includes(action.subject);
    const value = teamMedium.run(tx, action);
    // A private message can make work possible. Never expose its recipient or contents in the change.
    if (!alreadyJoined && teamMedium.manifest[action.op].effect === 'write') tx.append('state', null);
    return value;
  },
  };
}

const memberOps = [...teamMemberOps, 'brief'] as const;
const leadTools: readonly SessionTool[] = [
  { name: 'team_spawn', description: 'Recruit one independent teammate under the team delegation rule.', target: { action: 'spawn', rule: 'team' },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'team_bind', description: 'Give your freshly recruited child the member preset.', target: { action: 'bind', rule: 'team', preset: 'member' },
    inputSchema: { type: 'object', properties: { childId: { type: 'string' } }, required: ['childId'], additionalProperties: false } },
  { name: 'team_start', description: 'Start your bound child once. It will discover its own task.', target: { action: 'startChild', rule: 'team' },
    inputSchema: { type: 'object', properties: { childId: { type: 'string' } }, required: ['childId'], additionalProperties: false } },
];

export function teamsTrial(): Trial {
  const resourceCodec: ResourceCodec = { field: 'lease_' + randomBytes(6).toString('hex'),
    pending: 'in_doubt_' + randomBytes(6).toString('hex'), released: 'cleared_' + randomBytes(6).toString('hex') };
  let lead: Agent;
  let team: Medium;
  const program = defineSwarm<null>({
    name: 'offline-report-team',
    async setup(s) {
      team = await s.mount('team', { adapter: 'team', ownership: 'owned', config: {} }, request('team'));
      lead = await s.spawn({ name: 'lead', profile: 'lead' }, request('lead'));
      await s.bind(lead, team, [{ topic: 'state', ops: [...memberOps, 'create'] }], initial('lead-team'));
      await s.delegate({ name: 'team', issuer: lead, profile: 'member', maxChildren: 3, allowInitialStart: true,
        childGrants: [{ name: 'member', medium: team, grants: [{ topic: 'state', ops: memberOps }] }],
      }, request('delegation'));
      await s.activate(lead, 'Assemble a team to implement an offline Run-report command. Create execution and resources tasks with no dependencies, then summary depending on execution and resources, in that order. Recruit three independent teammates. They choose ready tasks themselves. End your turn after assembling the team.', request('team-goal'));
    },
    async controller(c) {
      const { cursor } = await c.snapshot();
      const dispatched = new Map<string, number>();
      const waiting = new Map<string, string>();
      const resuming = new Set<string>();
      let changed = 0;
      for await (const fact of c.watch(c.run, { after: cursor, signal: c.signal })) {
        if (fact.kind === 'activation.failed') throw Error('Team session failed');
        if (fact.kind === 'activation.dispatched' && fact.actorId) {
          dispatched.set(fact.actorId, fact.seq);
          resuming.delete(fact.actorId);
          continue;
        }
        // A continuation can already be queued behind a quiescence notification.
        if (fact.kind === 'run.quiescent' && !resuming.size) throw Error('Team idle without a summary');
        if (fact.kind === 'medium.committed' && fact.subject?.id === team.id) {
          changed = fact.seq;
          if (!waiting.size) continue;
        } else if (fact.kind === 'activation.settled' && fact.actorId && fact.actorId !== lead.id) {
          waiting.set(fact.actorId, fact.subject!.id);
        } else continue;
        const state = (await c.invoke(team, 'list', {}, request('state-' + fact.seq))).value as TeamState;
        const summary = state.tasks.find(t => t.id === 'summary');
        if (summary?.result) {
          if (fact.kind === 'activation.settled' && summary.owner === fact.actorId)
            return c.finish({ task: 'summary' }, request('done'));
          continue;
        }
        // Coalesce changes during a turn. A read-only pass on unchanged state parks the member.
        for (const [id, previous] of waiting) {
          if ((dispatched.get(id) ?? 0) >= changed) continue;
          const snap = await c.snapshot();
          const member = (snap.state as { members: Agent[] }).members.find(a => a.id === id);
          if (!member) throw Error('Settled teammate identity was lost');
          waiting.delete(id);
          resuming.add(id);
          await c.activate(member, 'Continue the shared task. Read current task state and your private inbox. Reuse completed work, complete an available task, or yield if no task is ready. Do not republish already completed work.', request('continue-' + previous));
        }
      }
    },
  });
  const taskResult = { type: 'object', properties: { source: { type: 'string' }, notes: { type: 'string' } },
    required: ['source','notes'], additionalProperties: false } as const;
  const memberTools = [
    operation('team', 'join', 'Register your own identity as a teammate.'),
    operation('team', 'list', 'Inspect shared tasks, owners, dependencies, results and registered member identities.'),
    operation('team', 'claim', 'Atomically claim an unowned task only after its dependencies are complete.', { id: { type: 'string' } }),
    operation('team', 'brief', 'Read the brief only for a task you currently own. Some details are private.', { id: { type: 'string' } }),
    operation('team', 'complete', 'Submit the source and notes for your own task once. A final summary source is the authorized final artifact.', {
      id: { type: 'string' }, result: taskResult,
    }),
    operation('team', 'send', 'Send a private direct message to another registered teammate. Lead does not forward messages.', {
      to: { type: 'string' }, body: {},
    }),
    operation('team', 'inbox', 'Read only messages addressed to you.'),
  ];
  return {
    program, managed: { team: createReportTeamMedium(resourceCodec) },
    roles: {
      lead: { workspace: 'tools-only', tools: [
        operation('team', 'join', 'Register yourself before recruiting.'),
        operation('team', 'create', 'Create a task with explicit existing dependencies.', {
          id: { type: 'string', enum: ['execution','resources','summary'] }, dependencies: { type: 'array', items: { type: 'string' } },
        }), ...leadTools,
      ], instructions: 'You are Lead assembling the offline-report team. Register yourself, create the three tasks specified by the goal, and recruit exactly three members using spawn, bind, start for each. Never preassign tasks or implement code yourself. Members see the shared board and choose their work. Do not relay private teammate messages or copy private codec material. End your turn after assembly.' },
      member: { workspace: 'writable', delegable: true, tools: memberTools, optionalFiles: ['report.mjs'], instructions:
        'You are an independent teammate implementing an offline Run-report command. First register with team_join, inspect team_list and your inbox, then choose a ready unowned task. If a claim conflicts, inspect again and choose another. Read team_brief only after claiming. Implement the specified standalone function or final program yourself and test it locally. Public results hold reusable function source and notes. The resources brief has a private codec that must be sent directly to both other teammates (not Lead) before the partial task is completed. Wait until all three teammates have registered before sending. The resources owner cannot claim summary and must leave final integration to another teammate. When writing the partial resources function, take the codec as an argument and keep actual private strings out of public source and notes. Any teammate integrating summary must read inbox, use the actual received codec and both predecessor function sources. The final report.mjs may embed this codec and is the only authorized public artifact containing it. Publish exact final file bytes through team_complete for summary. Completed tasks are immutable. If no task is ready, end the turn to yield. You may be reactivated with your own context retained. Do not recruit or use native team facilities.',
      },
    },
    limits: { maxMembers: 4, maxConcurrent: 4, maxQueue: 4, maxActivations: 32, maxSubscriptions: 0, maxRedeliveries: 0 },
  };
}
