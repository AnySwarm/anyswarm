import {
  TeamLoop,
  type Command,
  type Alert,
  type WorkerState,
} from '../../../examples/swarm-program/expressiveness/reference/legion/loop.js';
import type { Observation } from '../model.js';
import { seat } from './legacy.js';

type Signal = {
  at: number;
  kind: string;
  actor?: string;
  observe?: boolean;
  state?: WorkerState;
  type?: Alert['kind'];
  data?: { msg_id: number; from: string; thread: number };
  sentAt?: number;
};
export type Stimuli = {
  members: number;
  events: Signal[];
  initialNudges?: number;
  startMs?: number;
  suppressDeliveryAt?: number[];
  deliveryTrace?: boolean;
  deliver?: boolean;
};

export function clockProbe(input: Stimuli) {
  const members = Array.from({ length: input.members }, (_, i) => seat(i));
  const loop = new TeamLoop(members, {}, input.initialNudges ? { [seat(1)]: input.initialNudges } : {});
  const prompts: Command[] = [],
    trace: { actor: string; kind: string; at: number; round: number }[] = [];
  const timeline: unknown[] = [];
  const current = new Map<string, Command>();
  const deliver = (c: Command, at: number) => {
    if (!loop.delivered(c, at)) return;
    if (c.phase === 'loop') trace.push({ actor: c.agent, kind: 'loop_prompt', at, round: c.round });
    trace.push({ actor: c.agent, kind: 'turn_started', at, round: 0 });
  };
  const advance = (time: number, reconcile = false) => {
    for (const command of loop.tick(time, reconcile)) {
      prompts.push(command);
      current.set(command.agent, command);
      if (input.deliver !== false && !input.suppressDeliveryAt?.includes(time)) deliver(command, time);
    }
  };
  advance(input.startMs ?? 0);
  const first = new Map(current);
  for (const action of input.events) {
    const actor = action.actor ?? seat(1),
      at = action.at;
    switch (action.kind) {
      case 'tick':
      case 'reconcile':
        break;
      case 'complete':
        loop.complete(current.get(actor)!);
        break;
      case 'completeAll':
        for (const cmd of current.values()) loop.complete(cmd);
        break;
      case 'state':
        loop.state(actor, action.state!, at);
        break;
      case 'interrupted':
        loop.state(actor, 'stuck', at);
        break;
      case 'oldComplete':
        loop.complete(first.get(actor)!);
        break;
      case 'board': {
        const { msg_id: message, thread, from } = action.data!;
        loop.notice(actor, { kind: action.type!, message, thread, from }, at);
        break;
      }
      case 'deferred':
        if (loop.deferred(current.get(actor)!)) trace.push({ actor, at, kind: 'prompt_deferred', round: 0 });
        break;
      case 'deliver':
        for (const c of prompts) if (c.agent === actor && c.at === action.sentAt) deliver(c, at);
        break;
      default:
        throw Error('Unknown external event');
    }
    advance(at, action.kind === 'reconcile');
    if (action.observe) timeline.push({ at, prompts: [...prompts], status: [loop.status()] });
  }
  const events: Observation[] = [
    { key: 'trajectory', value: timeline },
    { key: 'membership', value: members },
  ];
  if (input.deliveryTrace) events.push({ key: 'deliveryTrace', value: trace });
  return { events, raw: { prompts, trace } };
}
