import { commandCode, failure, same } from '../contracts/commands.js';
import type { Activation, ObservationCursor, ReadSide, RunRef } from '../contracts/sdk.js';

const states = ['queued', 'dispatched', 'accepted', 'settled', 'failed', 'cancelled', 'unknown'] as const;
const dispatches = ['pending', 'accepted', 'rejected', 'unknown'] as const;
export type ActivationStatus = {
  state: (typeof states)[number];
  dispatch: (typeof dispatches)[number];
  cursor: ObservationCursor;
};
export type ActivationOutcome = ActivationStatus & {
  state: 'settled' | 'failed' | 'cancelled' | 'unknown';
  activation: Activation;
};

/** Point-in-time executor state. Acceptance does not certify a client write. */
export async function activationStatus(reader: ReadSide, activation: Activation): Promise<ActivationStatus> {
  if (activation?.kind !== 'activation') throw failure('INVALID');
  const snapshot = await reader.snapshot(activation);
  if (!same(snapshot.target, activation)) throw failure('DENIED');
  const value = snapshot.state as Partial<ActivationStatus> | null;
  const dispatch = value?.dispatch && dispatches.includes(value.dispatch) ? value.dispatch : 'unknown';
  const state = value?.state && states.includes(value.state) ? value.state : 'unknown';
  // A completion callback can resolve execution without proving admission.
  return {
    state: state === 'settled' && dispatch !== 'accepted' ? 'unknown' : state,
    dispatch,
    cursor: snapshot.cursor,
  };
}

/** Wait for one of the supplied identities to terminate or become uncertain.
 * No execution is started or cancelled. A stale watch is rebuilt from snapshots. */
export async function waitForAny(
  reader: ReadSide & { readonly run: RunRef },
  activations: Iterable<Activation>,
  options: { signal?: AbortSignal } = {},
): Promise<ActivationOutcome> {
  const turns = new Map<string, Activation>();
  for (const turn of activations) {
    if (turn?.kind !== 'activation' || turn.run !== reader.run.id || turns.has(turn.id))
      throw failure('INVALID');
    turns.set(turn.id, { ...turn });
  }
  if (!turns.size) throw failure('INVALID');
  const outcome = async (activation: Activation) => {
    const status = await activationStatus(reader, activation);
    const { state } = status;
    if (state === 'settled' || state === 'failed' || state === 'cancelled' || state === 'unknown')
      return { ...status, activation, state } as ActivationOutcome;
  };
  const { signal } = options;
  for (;;) {
    signal?.throwIfAborted();
    // Capture the cursor first so transitions during the scan cannot be missed.
    const { cursor } = await reader.snapshot(reader.run);
    for (const turn of turns.values()) {
      const result = await outcome(turn);
      if (result) return result;
    }
    try {
      for await (const fact of reader.watch(reader.run, { after: cursor, signal })) {
        const turn = fact.subject && turns.get(fact.subject.id);
        if (!turn || !same(turn, fact.subject!)) continue;
        const result = await outcome(turn);
        if (result) return result;
      }
      signal?.throwIfAborted();
      throw failure('CLOSING');
    } catch (error) {
      if (commandCode(error, 'UNKNOWN') !== 'GAP') throw error;
    }
  }
}
