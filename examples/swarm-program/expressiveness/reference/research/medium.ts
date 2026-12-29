import type { ManagedDefinition } from '@anyswarm/core/adapters';
import { ResearchWorkspace, json } from './workspace.js';
/** One transaction boundary for controlled fixtures and deployed Research. */
export function researchMedium(
  workspace: ResearchWorkspace,
  names: Map<string, string>,
  ops: readonly string[],
  notify = false,
): ManagedDefinition {
  const reads = new Set(['memory', 'task', 'source', 'findings', 'citation_task']);
  return {
    manifest: Object.fromEntries(
      ops.map((op) => [
        op,
        { topic: 'state', effect: reads.has(op) ? ('read' as const) : ('write' as const) },
      ]),
    ),
    run(tx, action) {
      const actor = names.get(action.subject);
      if (!actor) throw Error('Unknown research principal');
      if (reads.has(action.op)) return json(workspace.call(actor, action.op, action.input));
      const value = workspace.transact(tx, actor, action.op, action.input, action.activation?.id);
      if (notify && value.status !== 'rejected') tx.append('state', { changed: action.op });
      return json(value);
    },
  };
}
