import type { JsonValue, ServiceInterface, ServiceManifest } from './service-types.js';

export interface ServiceStorage {
  readonly id: string;
  readonly path: string;
  readonly format: string;
}

export interface ServiceResources {
  readonly cpu?: number;
  readonly memoryMb?: number;
}

export interface ServiceLifecycleContext {
  readonly runtimeId: string;
  readonly serviceId: string;
  readonly runDirectory: string;
  readonly state: string;
  readonly signal: AbortSignal;
  readonly resource?: JsonValue;
  readonly storage?: ServiceStorage;
  recordStorage(storage: ServiceStorage): void;
  /** Save the resource identity immediately after allocation, before readiness. */
  recordResource(resource: JsonValue): void;
}

/** Host-only hooks. stop disconnects attached connections and releases managed resources. */
export interface ServiceLifecycle {
  readonly ownership: 'managed' | 'attached';
  readonly implementationId: string;
  readonly storage?: ServiceStorage;
  readonly resources?: ServiceResources;
  validate?(resources: ServiceResources | undefined): void;
  discover?(context: ServiceLifecycleContext): Promise<ServiceInterface>;
  watchDirectory?(publish: (definition: ServiceInterface) => void): () => void;
  prepare(context: ServiceLifecycleContext): Promise<void>;
  ready?(context: ServiceLifecycleContext): Promise<boolean>;
  health?(context: ServiceLifecycleContext): Promise<JsonValue>;
  stop(context: ServiceLifecycleContext): Promise<void>;
  /** Must establish original resource/storage identity before opening admission. */
  restore?(context: ServiceLifecycleContext): Promise<'ready' | 'stopped' | 'blocked'>;
}

export interface ManagedServiceIdentity {
  readonly instanceId?: string;
  readonly ownership?: 'managed' | 'attached' | 'run' | 'external';
  readonly implementationId?: string;
  readonly storage?: ServiceStorage;
  readonly resource?: JsonValue;
  readonly manifest: ServiceManifest;
}
