import type { Agent, Json } from '@anyswarm/core/build';
import { compile } from './sdk.js';
import { collaboration } from './agensh.js';

import { context } from './tools.js';
export type MemberSpec = { name: string; profile: string; input: Json };
export type CollaborationOptions = {
  members: readonly MemberSpec[];
  boardAdapter?: string;
  onMember?: (member: Agent, spec: MemberSpec) => void;
};
export function collaborationProgram(options: CollaborationOptions) {
  const members: Agent[] = [];
  const program = compile(
    collaboration({
      members: options.members,
      context: { ...context, adapter: options.boardAdapter ?? context.adapter },
      register(member, spec) {
        members.push(member);
        options.onMember?.(member, spec);
      },
    }),
  );
  return { program, members };
}
