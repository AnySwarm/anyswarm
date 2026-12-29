import type { SessionTool } from '@anyswarm/core/sessions';
import { definePolicy, defineMedium, type Agent, type Json } from '@anyswarm/core/build';

export type MemberSpec = { name: string; profile: string; input: Json };
export type CollaborationOptions = {
  members: readonly MemberSpec[];
  boardAdapter?: string;
  tools?: readonly SessionTool[];
  onMember?: (member: Agent, spec: MemberSpec) => void;
};
/** The Program establishes authority only. Members decide which claims to make,
 * whether to negotiate, and when to read the independently persisted Board. */
export function collaborationProgram(options: CollaborationOptions) {
  const members: Agent[] = [];
  const board = defineMedium({ name: 'context', attached: options.boardAdapter ?? 'context',
    grants: [{ topic: 'state', ops: ['publish', 'read', 'snapshot', 'history', 'render', 'grep', 'unfold', 'retire'] }],
    tools: options.tools ?? [] });
  const program = definePolicy({
    name: 'agensh-collaboration',
    async setup(s) {
      for (const spec of options.members) {
        const member = await s.spawn({ name: spec.name, profile: spec.profile, use: [board] });
        members.push(member);
        options.onMember?.(member, spec);
        await s.input(member, spec.input);
      }
    },
  });
  return { program, members };
}
