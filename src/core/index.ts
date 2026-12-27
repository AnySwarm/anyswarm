// Author-facing Swarm Program API. The focused package entries allow a reader
// or builder to load without importing any runtime or deployment adapters.
export { defineSwarm } from '../build/index.js';
export { createHost, readOnly } from '../run/index.js';
export { openRecord } from '../analysis/index.js';
export type { Agent, AgentPort, Activation, Controller, Grant, Handle, Host, Medium, Program,
  ReadSide, RecordReader, Report, SafetyEnvelope, Setup, Topic, Wake } from '../contracts/sdk.js';
export type { HostOptions } from '../run/options.js';
