import { defineSwarm, type Agent, type Json, type Medium } from '@anyswarm/core/build';

export type MemberSpec = { name: string; profile: string; input: Json };
export type CollaborationOptions = {
  members: readonly MemberSpec[];
  boardAdapter?: string;
  onMember?: (member: Agent, spec: MemberSpec) => void;
};
/** The Program establishes authority only. Members decide which claims to make,
 * whether to negotiate, and when to read the independently persisted Board. */
export function collaborationProgram(options: CollaborationOptions) {
  const members: Agent[] = [];
  let board: Medium;
  const program = defineSwarm<null>({
    name: 'agensh-collaboration',
    async setup(s) {
      board = await s.mount(
        'context',
        { adapter: options.boardAdapter ?? 'context', ownership: 'attached', config: {} },
        { requestId: 'context' },
      );
      for (const [i, spec] of options.members.entries()) {
        const member = await s.spawn({ name: spec.name, profile: spec.profile }, { requestId: 'member-' + i });
        members.push(member);
        options.onMember?.(member, spec);
        await s.bind(member, board, [{ topic: 'state', ops: ['publish', 'read', 'snapshot', 'history', 'render', 'grep', 'unfold', 'retire'] }], {
          requestId: 'rights-' + i,
          ifVersion: 0,
        });
        await s.activate(member, spec.input, { requestId: 'start-' + i });
      }
    },
  });
  return { program, members };
}
