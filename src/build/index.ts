export { activationStatus, waitForAny, type ActivationStatus, type ActivationOutcome } from './activations.js';
import type { Json, Program } from '../contracts/sdk.js';

export type * from '../contracts/sdk.js';

/** Define once. Only Host.start may run setup, after registering ownership. */
export function defineSwarm<I extends Json>(program: Program<I>): Program<I> {
  return Object.freeze({ ...program });
}

export {
  defineMedium,
  type RoutedMedium, type MediumDescriptor,
  type MediumOperation,
  type MediumDeclaration,
  type Access,
} from './medium.js';
export { definePolicy } from './policy.js';
export type {
  Member,
  Turn,
  InputOptions,
  Delivery,
  DeliveryReceipt,
  MemberSpec,
  Assembly,
  Swarm,
  Policy,
  ControlEvent,
} from '../contracts/policy.js';
