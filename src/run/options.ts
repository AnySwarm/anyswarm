import type { Grant, Requirement } from '../contracts/sdk.js';
import type { AttachedMedium, ManagedDefinition, Executor, Provider, ArtifactSink } from '../contracts/ports.js';

export interface Profile {
  requireReceipt?: 'session' | 'client';
  /** Named overrides selected by trusted deployment configuration only. */
  workspaces?: Readonly<Record<string, { provider: Provider; executor: Executor } | import('../environments/workspace.js').Workspace>>;
  provider: Provider;
  executor: Executor;
  /** Only explicitly enabled profiles may be created by an Agent. */
  delegable?: boolean;
  externalInput?: boolean;
  /** Allow the Run operator to interrupt this member's current turn or retire the member. */
  externalControl?: boolean;
  /** Logical Medium names, independent of deployment-specific addresses. */
  ceiling?: Readonly<Record<string, readonly Grant[]>>;
  requires?: readonly Requirement[];
  artifacts?: ArtifactSink;
}

export interface HostOptions {
  profiles: Readonly<Record<string, Profile>>;
  managed?: Record<string, ManagedDefinition>;
  attached?: Record<string, () => AttachedMedium>;
  /** Private directory for on-disk receipts and review records. Omit for in-memory runs. */
  directory?: string;
  /** Opt into same-host continuation for a versioned autonomous Program with fixed topology. */
  durable?: boolean;
  version?: string;
  /** Independent live resource-operation limits across this Host's Runs. Defaults to eight each. */
  maxPreparing?: number;
  maxCleaning?: number;
  cleanupMs?: number;
  retention?: number;
  reconcileMs?: number;
  window?: number;
}
