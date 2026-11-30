export type ModelProtocol = 'responses' | 'chat-completions';

export type ModelThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
/** Native effort strings for supported levels; null explicitly disables a level. */
export type ModelThinkingLevelMap = Partial<Record<ModelThinkingLevel, string | null>>;

export interface ModelCapabilities {
  contextWindow: number;
  maxOutputTokens: number;
  tools: boolean;
  reasoning: boolean;
  /** Pi preserves omitted defaults; xhigh requires an explicit mapping on custom models. */
  thinkingLevelMap?: ModelThinkingLevelMap;
}

export interface ModelStreamTerminal {
  status: 'completed' | 'incomplete' | 'failed';
  usage?: { inputTokens: number; outputTokens: number };
}

/** Trusted Host code. Receives JSON and complete SSE data frames, without credentials. */
export interface ModelTransport {
  readonly id: string;
  readonly version: string;
  /** Wire protocol used by built-in executors when connecting to the Runtime gateway. */
  readonly clientProtocol?: ModelProtocol;
  /** Absolute path of the Agent-facing POST endpoint, relative to the origin. */
  readonly path: string;
  validateUpstream(url: URL): boolean;
  prepareRequest(body: unknown, policy: {
    model: string;
    maxOutputTokens: number | null;
    capabilities?: ModelCapabilities;
  }): Record<string, unknown> | null;
  stream(model: string): {
    /** Return a terminal status only when it is safe to replay the complete stream. */
    accept(data: string): ModelStreamTerminal | undefined;
  };
}

export function modelClientProtocol(protocol: ModelProtocol | ModelTransport = 'responses') {
  return typeof protocol === 'string' ? protocol : protocol.clientProtocol;
}

export function validateModelCapabilities(capabilities: ModelCapabilities | undefined) {
  if (capabilities === undefined) return;
  if (!capabilities || !Number.isSafeInteger(capabilities.contextWindow) || capabilities.contextWindow < 16 ||
      !Number.isSafeInteger(capabilities.maxOutputTokens) || capabilities.maxOutputTokens < 16 ||
      capabilities.maxOutputTokens > capabilities.contextWindow ||
      typeof capabilities.tools !== 'boolean' || typeof capabilities.reasoning !== 'boolean') {
    throw new TypeError('Model capabilities require a finite context window and output ceiling, plus tools and reasoning flags');
  }
  const mapping = capabilities.thinkingLevelMap;
  if (mapping !== undefined && (!mapping || typeof mapping !== 'object' || Object.getPrototypeOf(mapping) !== Object.prototype ||
      Object.entries(mapping).some(([level, value]) => !['off', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(level) ||
        (value !== null && (typeof value !== 'string' || !value.trim() || value.length > 128 || /[\u0000-\u001f\u007f]/.test(value)))))) {
    throw new TypeError('Model capabilities.thinkingLevelMap requires supported level keys and nonempty effort strings of at most 128 characters, or null');
  }
}
