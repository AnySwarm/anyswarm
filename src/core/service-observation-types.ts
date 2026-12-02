import type { JsonValue } from './service-types.js';

/** Data-only display hints evaluated against a JSON state using JSON Pointer. */
export interface ServiceStatePresentation {
  summary?: readonly { label: string; path: string }[];
  tables?: readonly {
    title: string;
    path: string;
    columns: readonly { label: string; path: string }[];
  }[];
}

/** Capture and business version facts supplied by the Service itself. */
export interface ServiceStateMetadata {
  capturedAt?: string;
  revision?: string;
  description?: string;
  presentation?: ServiceStatePresentation;
}

/** Explicit public projection produced by a running Service. */
export interface ServiceLiveState {
  readonly state: JsonValue;
  readonly capturedAt: string;
  readonly revision?: string;
  readonly presentation?: ServiceStatePresentation;
}

export interface ServiceStateSource {
  readonly name: string;
  readonly supported: boolean;
}

export type ServiceStateRead = (ServiceLiveState & { readonly status: 'available' }) | {
  readonly status: 'unsupported' | 'timeout' | 'error' | 'unavailable';
  readonly reason: string;
  /** Last successful capture by this Service instance, when available. */
  readonly capturedAt?: string;
};
