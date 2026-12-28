import { sessionProfile, type SessionOptions, type SessionEvent } from '@anyswarm/core/sessions';
import type { Agent } from '@anyswarm/core/build';
import { TeamWorkspace } from './workspace.js';

/** Session integration for automatic idle/error notices. Controller events do
 * not contain private final answers; capture them at the actual session boundary.
 * Pair this profile with teamsTrial; structural facts contain no final text. */
export function teamSessionProfile(
  workspace: TeamWorkspace,
  options: SessionOptions,
  nameOf: (agent: Agent) => string,
  integration: {
    notify?: boolean;
    /** Optional public diagnostic from an operator-owned gateway. Never forward raw provider bodies. */
    publicFailure?: (actor: string, activation: string, code: string) => string | undefined;
  } = {},
) {
  const frames = new Map<string, { final?: string; error?: string }>();
  const observe = (event: SessionEvent) => {
    const key = event.activation.id,
      row = frames.get(key) ?? {};
    if (event.type === 'final') row.final = event.text;
    if (event.type === 'event' && event.name === 'native.failure') row.error = JSON.stringify(event.data);
    frames.set(key, row);
    options.observe?.(event);
  };
  const profile = sessionProfile({ ...options, observe }),
    dispatch = profile.executor.dispatch;
  profile.executor.dispatch = (activation, agent, cause, port, signal, onSettled) =>
    dispatch(activation, agent, cause, port, signal, (state) => {
      const actor = nameOf(agent),
        frame = frames.get(activation.id);
      frames.delete(activation.id);
      if (workspace.approvedShutdown.has(actor)) workspace.shutdownSettlements.set(actor, activation.id);
      if (integration.notify !== false && actor !== workspace.options.lead && workspace.live.has(actor))
        workspace.notify(
          actor,
          state === 'failed'
            ? {
                status: 'failed',
                error:
                  (frame?.error && integration.publicFailure?.(actor, activation.id, frame.error)) ??
                  frame?.error ??
                  'Session execution failed',
              }
            : { status: 'idle', text: frame?.final ?? '' },
        );
      onSettled?.(state);
    });
  return profile;
}
