import { randomBytes } from 'node:crypto';
import type { Agent } from '@anyswarm/core/build';
import { exchangeTrial, liveLegion, lostReplyTrial } from '../../examples/swarm-program/expressiveness/live/board.js';
import { longTrial } from '../../examples/swarm-program/expressiveness/live/continuous.js';
import { knowledgeTrial } from '../../examples/swarm-program/expressiveness/live/knowledge.js';
import { researchTrial } from '../../examples/swarm-program/expressiveness/live/research.js';
import { compilerTrial, handoverTrial, lockRecoveryTrial } from '../../examples/swarm-program/expressiveness/live/team.js';
import { teamsTrial } from '../../examples/swarm-program/expressiveness/live/teams.js';
import type { Trial } from '../../examples/swarm-program/expressiveness/live/trial.js';
import { campaign, type Case } from './campaign.js';
import { sha256 } from './route.js';
import { gitSeed } from './git/team.js';
import type { GitCase } from './git/proof.js';

export interface Controls {
  remaining(): number;
  claimed: Promise<string>;
  recover(holder: Agent): Promise<void>;
  late(old: Agent, successor: Agent): Promise<void>;
}
export function usesGit(id: Case): id is GitCase {
  return ['G0', 'G1', 'FG', 'A0', 'A1', 'FA'].includes(id);
}

const fragments = (size: number) => Array.from({ length: size }, () => randomBytes(8).toString('hex'));

function policy(id: Case, controls: Controls): Trial {
  switch (id) {
    case 'P0': case 'P1': case 'P2': case 'P3': case 'P4': case 'P5': return exchangeTrial('pair', fragments(2));
    case 'B': return exchangeTrial('board', fragments(4));
    case 'L0': case 'L1': return liveLegion(id === 'L1');
    case 'L2': return longTrial('legion', controls.remaining);
    case 'FL': return lostReplyTrial(fragments(2));
    case 'G0': return compilerTrial();
    case 'G1': return longTrial('git', controls.remaining);
    case 'FG': return lockRecoveryTrial(controls.claimed, controls.recover);
    case 'A0': return handoverTrial();
    case 'A1': return longTrial('agensh', controls.remaining);
    case 'FA': return handoverTrial(controls.late);
    case 'S': return knowledgeTrial();
    case 'R1': case 'R2': case 'R3': return researchTrial(id);
    case 'T': return teamsTrial();
  }
}

const completion = 'Finish this activation with a nonempty final text answer, even after successful tool calls. ' +
  'Follow any required answer format exactly. If no format is specified, give a brief completion status.';

export function application(id: Case, controls: Controls): Trial {
  return withCompletion(policy(id, controls));
}

export function withCompletion(trial: Trial): Trial {
  const roles = Object.fromEntries(Object.entries(trial.roles).map(([name, role]) =>
    [name, { ...role, instructions: role.instructions + ' ' + completion }]));
  return { ...trial, roles };
}

// Deployment choices in the approved cases. The tool drivers and environments
// do not know case IDs, team roles, workspace contents or intervention names.
function conditions(id: Case) {
  return {
    workspace: usesGit(id) ? 'clone' : id.startsWith('P') ? 'worktree' : id === 'L2' ? 'checkpoints' : 'empty',
    intervention: id === 'FL' ? 'drop-reply' : id === 'FA' ? 'defer-write' : id === 'FG' ? 'stop-holder' : 'none',
    ...(id === 'FG' && { recoveryTask: 'recover' }),
  } as const;
}

/** The complete compiled application hash covers dynamic prompts and field construction separately. */
export function describeTrial(id: Case) {
  const unused = () => { throw Error('Preparation must not execute a trial'); };
  const app = application(id, { remaining: unused, claimed: new Promise(() => {}), recover: unused, late: unused });
  const roles = Object.entries(app.roles);
  const digest = (value: unknown) => sha256(JSON.stringify(value));
  return {
    id, ...campaign[id], ...conditions(id), name: app.program.name, maxMembers: app.limits.maxMembers,
    maxConcurrent: app.limits.maxConcurrent, durationMs: campaign[id].minutes * 60_000,
    instructions: digest(roles.map(([name, role]) => [name, role.instructions])),
    tools: digest(roles.map(([name, role]) => [name, role.tools])),
    media: digest(Object.entries(app.managed).map(([name, medium]) => [name, medium.manifest])),
    ...(usesGit(id) && { initialGitFiles: digest(gitSeed(id)) }),
  };
}
