import { rename } from 'node:fs/promises';
import { join } from 'node:path';
import { localWorktree, type ExecutionEnvironment } from '@anyswarm/core/sessions';
import type { SharedMain } from './repository.js';
import type { Team } from './team.js';

/** Trusted Linux only. Transfer each newly created, disposable clone into its
 * lease exactly once. Keep the native CWD and the Git tool on that same clone.
 * Release removes the private clone. The team remote remains caller-owned. */
export function teamLocal(root: string, team: Team, repo: SharedMain): ExecutionEnvironment {
  const projectsRoot = join(root, 'workspaces');
  const base = localWorktree({ root: join(root, 'registry'), projectsRoot });
  const assigned = new Map<string, string>();
  return {
    ...base,
    async execute(lease, command, io) {
      if (!io.start) throw Error('Missing trusted session start identity');
      const { self } = io.start;
      const actor = team.name(self.id);
      if (self.generation !== team.member(actor).generation) throw Error('Obsolete team member');
      const existing = assigned.get(actor);
      if (existing !== undefined && existing !== lease.resourceKey) throw Error('Unexpected team lease');
      if (!existing) {
        const target = join(projectsRoot, lease.resourceKey, 'project');
        await rename(repo.directory(actor), target);
        repo.directories.set(actor, target);
        assigned.set(actor, lease.resourceKey);
      }
      return base.execute(lease, command, io);
    },
  };
}
