// Author-facing Swarm Program API. The focused package entries allow a reader
// or builder to load without importing any runtime or deployment adapters.
export { defineSwarm } from '../build/index.js';
export { createHost, readOnly } from '../run/index.js';
export { mcp, type MCPDescriptor, type MCPOptions } from '../adapters/mcp.js';
export { openRecord } from '../analysis/index.js';
export type { Agent, AgentPort, Activation, Controller, Grant, Handle, Host, Medium, Program,
  ReadSide, RecordReader, Report, SafetyEnvelope, Setup, Topic, Wake } from '../contracts/sdk.js';
export type { HostOptions } from '../run/options.js';
export {
  definePolicy,
  defineMedium,
  type RoutedMedium,
  type MediumDescriptor,
  type Delivery,
  type DeliveryReceipt,
  type InputOptions,
  type MediumDeclaration,
  type MediumOperation,
  type Access,
  type Member,
  type Turn,
  type MemberSpec,
  type Assembly,
  type Swarm,
  type Policy,
  type ControlEvent,
} from '../build/index.js';
export {
  startSwarm,
  planSwarm,
  type SwarmOptions,
  type SwarmHandle,
  type Duration,
  type SwarmPlan,
} from '../run/index.js';
