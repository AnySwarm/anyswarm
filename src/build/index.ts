export { activationStatus, waitForAny, type ActivationStatus, type ActivationOutcome } from './activations.js';
import type { Json, Program } from '../contracts/sdk.js';

export type * from '../contracts/sdk.js';

/** Define once. Only Host.start may run setup, after registering ownership. */
export function defineSwarm<I extends Json>(program: Program<I>): Program<I> {
  return Object.freeze({ ...program });
}
