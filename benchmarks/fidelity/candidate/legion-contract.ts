import type { Json } from '@anyswarm/core/build';
import type { Packet } from '../model.js';
import { controlledSeats } from './legion-seats.js';

type Step = { actor: string; op: string; args: Record<string, Json>; at: number };
function stable(result: Record<string, Json>) {
  if (result.error) return { outcome: String(result.error), page: null };
  const messages = (result.messages as Json[] | undefined)?.map((value) => {
    if (typeof value === 'string') return value;
    const m = value as Record<string, Json>,
      sender = m.sender as Record<string, Json>;
    return {
      id: m.id,
      seq: m.seq,
      author: sender.external_id,
      text: m.body,
      replyTo: m.reply_to,
      ...(m.reason
        ? {
            reason: m.reason,
            unread: m.unread,
            channel: (m.channel as Record<string, Json>).name,
            channelKind: (m.channel as Record<string, Json>).kind,
          }
        : {}),
    };
  });
  return {
    outcome: 'accepted',
    page: { messages, next_cursor: result.next_cursor, has_more: result.has_more },
  };
}
/** Invoke the author Program's actual tools through authorized live AgentPorts. */
export async function boardContract(packet: Packet) {
  const { result, raw, records } = await controlledSeats(undefined, async ({ invoke, advance }) => {
    const observations = [];
    for (const step of packet.input.actions as Step[]) {
      await advance(step.at);
      const result = await invoke(step.actor, step.op, step.args);
      observations.push({
        actor: step.actor,
        operation: step.op,
        input: step.args,
        ...(step.op === 'post'
          ? { outcome: result.error ?? 'accepted', post: { id: result.id, replyTo: result.reply_to } }
          : stable(result)),
      });
    }
    return observations;
  });
  return { events: [{ key: 'boardBehavior', value: result }], raw, records };
}
