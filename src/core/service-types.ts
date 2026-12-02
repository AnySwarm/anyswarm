import type { ServiceLiveState, ServiceStateMetadata } from './service-observation-types.js';
import type { ServiceLifecycle } from './service-lifecycle-types.js';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export type ServiceToolMode = 'direct' | 'code' | 'cli';

export interface ServiceOperation {
  description: string;
  inputSchema?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  sideEffect?: 'read' | 'write';
  idempotent?: boolean;
  timeoutMs?: number;
  usage?: string;
}

export interface ServiceInterface {
  description: string;
  operations: Readonly<Record<string, ServiceOperation>>;
}

export type ServiceProvider = 'in-process' | 'http' | 'mcp' | 'cli';

/** create allocates local adapter state only. Lifecycle hooks own resource acquisition. */
export interface ServiceDefinition {
  /** Captured provider implementation/configuration identity for recovery. */
  configurationFingerprint?: string;
  recoverySupported?: boolean;
  interface?: ServiceInterface;
  provider: ServiceProvider;
  endpoint?: ServiceManifest['endpoint'];
  /** A provider which discovers its operations during Runtime preparation. */
  discoversOperations?: boolean;
  create(): { adapter: ServiceAdapter; lifecycle?: ServiceLifecycle };
}

export interface ServiceRegistrationOptions {
  toolMode?: ServiceToolMode;
}

export type ServiceContent = { type: string; [field: string]: JsonValue };
export type ServicePublicError = { code: string; message: string; details?: JsonValue; retryable?: boolean };
export interface ServiceCallMetadata {
  operationId: string;
  attemptId: string;
  requestOutcome: 'not_executed' | 'returned' | 'unknown';
  failureSource?: 'service' | 'bridge' | 'transport';
}
export type ServiceReply<T = JsonValue> = (
  | { ok: true; result: T; content?: readonly ServiceContent[] }
  | { ok: false; error: ServicePublicError; content?: readonly ServiceContent[] }
) & { meta?: ServiceCallMetadata };

export interface ServiceManifest {
  id: string;
  title: string;
  purpose: string;
  provider_version: string;
  contract_version: '2';
  toolMode?: ServiceToolMode;
  endpoint: { transport: 'in-process' } | { transport: 'http-json'; url: string };
  capabilities: readonly ServiceCapability[];
}

export interface ServiceCapability {
  name: string;
  operation: string;
  description: string;
  side_effect: 'read' | 'write';
  idempotent: boolean;
  help: { when: string; ref?: string };
  input_schema: Record<string, unknown>;
  output_schema: Record<string, unknown>;
  errors: readonly { code: string; retryable: boolean }[];
  path?: string;
  /** Host-registered invocation deadline, 1..86400000 ms. Defaults to 30000. */
  timeout_ms?: number;
}

export interface ServiceCaller {
  runtimeId: string;
  agentId: string;
  profile: string;
  binding?: string;
}

export interface ServiceRequest {
  manifest: ServiceManifest;
  capability: ServiceCapability;
  input: JsonValue;
  envelope: { operation_id: string; [key: string]: unknown };
  caller: ServiceCaller;
  signal: AbortSignal;
  /** Recheck caller authority immediately before a Service commits its side effect. */
  assertAuthorized(): void;
}

export interface ServiceAdapter {
  invoke(request: ServiceRequest): JsonValue | Promise<JsonValue>;
  /** Explicit envelope variant for providers. The ordinary invoke method returns a business value. */
  invokeReply?(request: ServiceRequest): ServiceReply | Promise<ServiceReply>;
  /** Host confirmation that an uncertain HTTP write cannot continue to change remote state. */
  confirmQuiescent?(options: { signal: AbortSignal }): boolean | Promise<boolean>;
  /** Optional host-only read of an explicitly public, bounded projection while ready. */
  readState?(options: { signal: AbortSignal }): ServiceLiveState | Promise<ServiceLiveState>;
  /** Optional bounded host-only snapshot called during retirement or Runtime close. */
  exportState?(options: { signal: AbortSignal }): JsonValue | Promise<JsonValue>;
  /** Optional public capture facts and declarative display hints for that exact export. */
  exportStateMetadata?(state: JsonValue): ServiceStateMetadata;
}
