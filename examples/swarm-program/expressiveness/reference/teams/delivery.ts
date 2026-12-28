import { randomUUID } from 'node:crypto';
import type { Agent, Controller } from '@anyswarm/core/build';
import type { TurnEnd } from '../turns.js';
import { asJson, type TeamWorkspace, type ModelDelivery } from './workspace.js';

/** FULL is a definite queue refusal. A second try uses a fresh request
 * identity because an exact retry of the rejected command replays its result. */
export async function deliver(
  c: Controller,
  workspace: TeamWorkspace,
  name: string,
  agent: Agent,
  input: object,
) {
  for (let attempt = 0; ; attempt++) {
    const requestId = 'mail-' + randomUUID();
    const messages = workspace.reserve(name, requestId);
    let activation;
    try {
      activation = await c.activate(agent, asJson({ ...input, messages }), { requestId });
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code && ['FULL', 'DENIED', 'CLOSING', 'INVALID'].includes(code)) {
        if (messages.length) workspace.refused(name, requestId);
        if (code === 'FULL' && attempt === 0) continue;
      }
      throw error;
    }
    if (messages.length) workspace.admitted(name, requestId, activation);
    return activation;
  }
}

/** Consumption means the exact recipient turn completed. Independent client
 * receipts must still establish which bytes were emitted or acted on. */
export function confirmDelivery(
  workspace: TeamWorkspace,
  end: TurnEnd,
  observe?: (value: ModelDelivery) => void,
) {
  const { name, turn, state, rejected } = end;
  if (!workspace.pending.has(name)) return;
  if (rejected) workspace.resolveDelivery(name, turn, 'rejected');
  if (state !== 'settled') throw Error(rejected ? 'Recipient refused turn' : 'Unknown mailbox delivery');
  const messages = workspace.resolveDelivery(name, turn, 'settled');
  const value: ModelDelivery = { actor: name, boundary: 'idle', messages };
  workspace.deliveries.push(value);
  observe?.(structuredClone(value));
}
