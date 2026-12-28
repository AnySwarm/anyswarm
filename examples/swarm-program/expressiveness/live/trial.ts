import type { AttachedMedium, ManagedDefinition } from '@anyswarm/core/adapters';
import type { Program, SafetyEnvelope } from '@anyswarm/core/build';
import type { SessionTool } from '@anyswarm/core/sessions';

export interface Role {
  instructions: string;
  workspace: 'tools-only' | 'writable';
  tools: readonly SessionTool[];
  delegable?: boolean;
  /** Optional paths relative to the worktree to collect privately after stopping the writer. */
  files?: readonly string[];
  /** Only the elected owner has to produce these files. The application verifier checks ownership. */
  optionalFiles?: readonly string[];
}

export interface Trial {
  program: Program<null>;
  roles: Record<string, Role>;
  managed: Record<string, ManagedDefinition>;
  attached?: Record<string, () => AttachedMedium>;
  limits: Omit<SafetyEnvelope, 'deadlineMs' | 'turnMs'> & { turnMs?: number };
}

export function operation(
  medium: string, op: string, description: string, properties: Record<string, import('@anyswarm/core/build').Json> = {},
  topic = 'state',
): SessionTool {
  return {
    name: medium + '_' + op, description, target: { medium, topic, op },
    inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
  };
}
