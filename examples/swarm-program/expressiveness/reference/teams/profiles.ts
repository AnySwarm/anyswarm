import { sessionProfile, type SessionOptions, type SessionEvent } from '@anyswarm/core/sessions';
import type { Agent } from '@anyswarm/core/build';
import { TeamWorkspace } from './workspace.js';

/** Session integration for automatic idle/error notices. Controller events do
 * not contain private final answers; capture them at the actual session boundary.
 * Use teamsTrial({notify:false}) to avoid duplicate generic notices. */
export function teamSessionProfile(
  workspace: TeamWorkspace,
  options: SessionOptions,
  nameOf: (agent: Agent) => string,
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
      if (actor !== workspace.options.lead && workspace.live.has(actor))
        workspace.notify(
          actor,
          state === 'failed'
            ? { status: 'failed', error: frame?.error ?? 'Session execution failed' }
            : { status: 'idle', text: frame?.final ?? '' },
        );
      onSettled?.(state);
    });
  return profile;
}
