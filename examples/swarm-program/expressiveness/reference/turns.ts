import {
  activationStatus,
  type Activation,
  type Controller,
  type ObservationCursor,
} from '@anyswarm/core/build';

export type TurnEnd = {
  name: string;
  turn: Activation;
  state: 'settled' | 'failed' | 'cancelled' | 'unknown';
  rejected: boolean;
};

/** Dynamic policies also react to Medium changes before a peer ends its turn.
 * They track the exact turns they submitted, including time spent in the queue.
 * An undefined update means "recheck your own work", never a settlement. */
export async function* updates(
  controller: Controller,
  active: Map<string, Activation>,
  after: ObservationCursor,
): AsyncGenerator<TurnEnd | undefined> {
  const signal = controller.signal;
  while (!signal.aborted) {
    try {
      for await (const fact of controller.watch(controller.run, { after, signal })) {
        if (
          !['activation.settled', 'activation.failed', 'activation.cancelled', 'activation.unknown'].includes(
            fact.kind,
          )
        ) {
          yield undefined;
          continue;
        }
        const turn = fact.subject;
        if (turn?.kind !== 'activation') throw Error('Missing activation identity');
        const entry = [...active].find(
          ([, x]) => x.id === turn.id && x.run === turn.run && x.generation === turn.generation,
        );
        if (!entry) continue;
        const [name] = entry;
        active.delete(name);
        if (
          fact.kind === 'activation.settled' &&
          (fact.data as { dispatch?: string })?.dispatch !== 'accepted'
        )
          throw Error('Turn settled without positive executor admission');
        yield {
          name,
          turn,
          state: fact.kind.slice('activation.'.length) as TurnEnd['state'],
          rejected: (fact.data as { dispatch?: string })?.dispatch === 'rejected',
        };
      }
      if (!signal.aborted) throw Error('Unexpected end of controller observations');
      return;
    } catch (error) {
      if ((error as { code?: string })?.code !== 'GAP') throw error;
    }
    // Re-establish a cursor before checking exact identities. Events that also
    // appear after that cursor cannot complete a different activation.
    after = (await controller.snapshot()).cursor;
    for (const [name, turn] of [...active]) {
      const { state, dispatch } = await activationStatus(controller, turn);
      if (state === 'queued' || state === 'dispatched' || state === 'accepted') continue;
      if (state === 'settled' && dispatch !== 'accepted') throw Error('Uncertain executor admission');
      active.delete(name);
      yield { name, turn, state, rejected: dispatch === 'rejected' };
    }
    yield undefined;
  }
}
