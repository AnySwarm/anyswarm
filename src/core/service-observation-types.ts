/** Data-only display hints evaluated against an exported JSON state using JSON Pointer. */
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
