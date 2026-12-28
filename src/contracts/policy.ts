import type { Activation, Agent, AgentPort, Controller, Json, Program, Setup } from './sdk.js';
import type { Access } from '../build/medium.js';
import type { SessionTool } from '../sessions/tools.js';

export type Member = Agent & { readonly name: string };
export type Turn = Activation & { readonly initial: boolean };
export interface MemberSpec {
  name: string;
  profile: string;
  /** A deployment-defined name, never a path from the Program. */
  workspace?: string;
  use?: readonly Access[];
  prompt?: Json;
}
export interface Assembly {
  spawn(spec: MemberSpec & { count: number }): Promise<readonly Member[]>;
  spawn(spec: MemberSpec & { count?: never }): Promise<Member>;
  input(member: Member, input: Json): Promise<Turn>;
}
export interface Swarm extends Assembly {
  idle(member: Member): boolean;
  stop(member: Member): Promise<void>;
  finish(result: Json): Promise<void>;
}
export type ControlEvent =
  | { kind: 'open'; at: number }
  | {
      kind: 'accepted' | 'refused' | 'unknown' | 'settled' | 'cancelled' | 'failed';
      at: number;
      turn: Turn;
      agent: Member;
    };
export interface Policy {
  name: string;
  setup(swarm: Assembly): Promise<void>;
  onEvent?(swarm: Swarm, event: ControlEvent): Promise<void>;
  failures?: 'fail' | 'handle';
  until?: 'initial-turns';
  result?(): Json;
}

/** @internal Only trusted Program ports can attach a policy to the current Host. */
export const policyHost = Symbol('policyHost');
/** @internal */
export interface PolicyHost {
  setup(policy: Policy, setup: Setup): Promise<void>;
  controller(controller: Controller): Promise<void>;
}
/** @internal */
export const policyPrograms = new WeakSet<Program<null>>();
/** @internal */
export const projections = new WeakMap<AgentPort, readonly SessionTool[]>();
