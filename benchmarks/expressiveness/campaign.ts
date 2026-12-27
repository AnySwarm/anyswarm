import type { NativeSettings } from '@anyswarm/core/sessions';

export type EnvironmentName = 'docker' | 'worktree' | 'opensandbox';

function trial(minutes: number, backend: NativeSettings['backend'] = 'codex', environment: EnvironmentName = 'docker') {
  return { minutes, backend, environment };
}

/** The approved sampling plan. Model and route are supplied separately by the operator. */
export const campaign = {
  P0: trial(5), B: trial(5), P1: trial(5, 'pi'), P2: trial(5, 'dsh'), P3: trial(5, 'freehand'),
  P4: trial(5, 'codex', 'worktree'), P5: trial(5, 'codex', 'opensandbox'),
  L0: trial(8), L1: trial(8), L2: trial(60), FL: trial(8),
  G0: trial(15), G1: trial(60), FG: trial(8),
  A0: trial(12), A1: trial(60), FA: trial(8),
  S: trial(15), R1: trial(6), R2: trial(6), R3: trial(6), T: trial(15),
};
export type Case = keyof typeof campaign;
export const projects = { L2: 'pastel', G1: 'fd', A1: 'pandoc' } as const;
export type Project = typeof projects[keyof typeof projects];
export function projectFor(id: Case): Project | undefined {
  return Object.hasOwn(projects, id) ? projects[id as keyof typeof projects] : undefined;
}
