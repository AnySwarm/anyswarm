import type { Activation, Agent, Json } from './sdk.js';
import type { Lease, Provider } from './ports.js';

/** A trusted deployment command. Session data travels over a separate line protocol. */
export interface SessionCommand {
  command: string;
  args?: readonly string[];
  env?: Readonly<Record<string, string>>;
}

export interface SessionIO {
  /** Trusted session envelope before encoding. Absent for lower-level transports. */
  start?: NativeInput<string>;
  signal: AbortSignal;
  input: string;
  onLine(line: string): Promise<string | undefined>;
}

/** Each invocation starts in the same selected project with its own persistent home. */
export interface ExecutionEnvironment {
  provider: Provider;
  /** Only trusted host-process environments may use local account authentication. */
  trustedLocal?: true;
  execute(lease: Lease, command: SessionCommand, io: SessionIO): Promise<'settled' | 'failed' | 'unknown'>;
  stop(lease: Lease): Promise<'stopped' | 'unknown'>;
  readFile(lease: Lease, path: string, maxBytes: number): Promise<Uint8Array>;
}

export interface NativeTool {
  name: string;
  description: string;
  inputSchema: Json;
}

export interface NativeSettings<Backend extends string = 'codex' | 'pi' | 'dsh' | 'freehand'> {
  backend: Backend;
  /** Trusted local Pi SDK configuration. No credentials travel in this reference. */
  piProfile?: { directory: string; provider: string };
  localAuth?: { directory: string; permission: 'read-only' | 'workspace-write'; mode?: 'chatgpt' | 'gateway'; provider?: string; configuredModel?: boolean; control?: {path:string;token:string} };
  model: string;
  effort: string;
  baseUrl: string;
  /** Use only a credential scoped to this worker and deployment. */
  apiKey: string;
  instructions?: string;
  /** Private Codex diagnostics only. Commands may include sensitive arguments. */
  captureCommands?: boolean;
  workspace: 'tools-only' | 'writable';
  binary?: string;
  module?: string;
}

export interface NativeInput<Backend extends string = NativeSettings['backend']> {
  type: 'start';
  self: Agent;
  activation: Activation;
  prompt: string;
  tools: readonly NativeTool[];
  settings: NativeSettings<Backend>;
}

export interface NativeCall {
  type: 'call';
  id: string;
  name: string;
  arguments: Json;
}

export type NativeReply =
  | { type: 'result'; id: string; ok: true; value: Json }
  | { type: 'result'; id: string; ok: false; code: string };

export type NativeOutput =
  | { type: 'session'; backend: string; sessionId: string; resumed: boolean }
  | NativeCall
  | { type: 'event'; name: string; data: Json }
  | { type: 'final'; text: string };
