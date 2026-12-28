import { readFileSync } from 'node:fs';
import type { SessionCommand } from '@anyswarm/core/sessions';
import { compilerScaffold, compilerTeamInstructions } from '../../../examples/swarm-program/expressiveness/compiler.js';
import type { Case } from '../campaign.js';

const locks = `
Use the provided Python helper, not a force push. Your branch started at the same main revision as every peer.
Your trusted identity is git config user.name. Do not change your credentials or the helper.
Choose a short task slug using lower-case letters, digits and hyphens. Inspect the tree and current_tasks first.
Run python3 job.py claim TASK before editing. It creates and pushes current_tasks/TASK with your ID.
A rejection updates your clean checkout. Review the new locks and completed files and select your next task.
Implement and locally test what you own. Run python3 job.py publish TASK to commit the contribution and
release the lock together. A conflict requires preserving both edits, rebasing and retesting before retry TASK.
Never abandon a lock. Use git pull --rebase to inspect other integrated work and check the result together.
Do not expose hidden configuration, paths outside your project, or authentication data.
`;

const shared = `
Work only in solution/. Use public context for integrated commit IDs and summaries and your private inbox to negotiate.
Intentions may overlap. Never create lock files. No person assigns you a task. Never change credentials or force push.
Your public actor ID is git config user.name. Use python3 job.py post workspace to commit your changes to main.
If it is rejected, inspect origin/main, rebase, resolve conflicts, run local checks again and then
python3 job.py retry workspace. Only after remote acceptance may you call context_publish with the exact commit ID.
Pull integrated changes with git pull --rebase. Keep TEAM.md, .gitignore and job.py unchanged.
`;

const negotiated = `
Controlled coordination exercise. Build a JavaScript word counter. All exports are named ESM functions.
Both original members first call context_claim with task normalize. Do not skip this if another claim exists.
Read public context until both claims exist. Negotiate privately. The earlier claimant should ask the other
to handle tokenize using context_send. Read your inbox before switching. Record a switch by claiming tokenize.
The tokenizer should suggest lowercasing via context_suggest with unique id lower. Implement tokenize(text)
in solution/tokenize.mjs, returning nonempty whitespace-separated words. Keep your initial base until the
normalizer has pushed. Then try to post your independent change from that original base, recover from the
expected stale write by following the retry instructions, integrate and publish. Stay on the team.
The normalizer should inspect suggestions and call context_accept on lower, implement normalize(text)
in solution/normalize.mjs to trim and lowercase, publish the integrated change, then call context_retire
with that checkpoint and a handoff. Never transfer private history.
If newcomer is true, ignore the original negotiation. Check your fresh inbox and inspect public summaries.
Claim count. Get both integrated modules before writing solution/count.mjs exporting count(text).
count(text) returns the total number of words as a single integer. Count every occurrence.
Use both normalize and tokenize. Test mixed-case, blank and multiple spaces. Post and publish the result.
`;

const delayed = `
Controlled retirement exercise. Both original members claim step. Check public context until both claims appear.
The first to declare writes solution/first.txt containing 41. Publish that commit. Before volunteering to retire,
run python3 job.py delay workspace once. It prepares a valid new solution/late.txt commit and its actual Git
receive-pack packet from your published HEAD using a temporary index, without changing your HEAD or worktree.
The team service validates and holds that write unsent. Next call context_claim with task late-write once.
That call is deliberately delayed and returns UNKNOWN. Do not retry it. Only then volunteer to retire with
the original integrated checkpoint. The other initial member writes solution/peer.txt containing present, publishes and stays.
A newcomer reads its private inbox and public context, claims successor, checks out the integrated checkpoint
and writes the number from first.txt plus one into solution/answer.txt. Post, verify and announce your commit.
`;

const recover = `
This is a controlled lock recovery drill. The only task is recover. Try python3 job.py claim recover.
The first member to acquire it MUST pause immediately after the claim by running sleep 90. The host will
stop that writer. Do not release or steal the lock. If your attempt was rejected, use git pull --rebase
every few seconds until the recovery commit is visible and the lock is gone, then claim recover.
The new verified holder must NOT sleep. It writes the decimal sum of the numbers in numbers.txt into
solution/answer.txt, then runs python3 job.py publish recover. Verify the published value and end your turn.
`;

export function gitSeed(id: Case) {
  const exclusive = ['G0', 'G1', 'FG'].includes(id);
  const plans: Partial<Record<Case, string>> = {
    G0: compilerTeamInstructions.replace('current_tasks/TASK.json', 'current_tasks/TASK') + locks,
    G1: 'Rebuild fd in solution/. Pick small testable features. Integrate functionality from other peers.\n' + locks,
    FG: locks + recover,
    A0: shared + negotiated,
    A1: 'Rebuild Pandoc in solution/. Use the shared repository to extend peer contributions.\n' + shared,
    FA: shared + delayed,
  };
  const instructions = plans[id];
  if (!instructions) throw Error('A Git trial is required');
  const seed: Record<string, string> = {
    'TEAM.md': instructions,
    'job.py': readFileSync(new URL('./job.py', import.meta.url), 'utf8'),
    '.gitignore': 'solution/executable\n__pycache__/\n*.o\n',
  };
  if (id === 'G0') seed['compile.mjs'] = compilerScaffold;
  if (id === 'FG') seed['numbers.txt'] = '121\n49\n3\n';
  return { seed, protectedPaths: Object.keys(seed), mode: exclusive ? 'locks' as const : 'shared' as const };
}

export function cloneCommand(url: string, actor: string, password: string): SessionCommand {
  const authorization = 'Authorization: Basic ' + Buffer.from(actor + ':' + password).toString('base64');
  return {
    command: '/bin/sh',
    args: ['-ec', `
git --config-env=http.extraHeader=TEAM_AUTH clone --quiet --single-branch --branch main "$TEAM_URL" .
git config --local user.name "$TEAM_ACTOR"
git config --local user.email member@example.invalid
git config --local http.extraHeader "$TEAM_AUTH"
git config --local pull.rebase true
mkdir -p solution current_tasks
git rev-parse HEAD
`],
    env: { TEAM_AUTH: authorization, TEAM_URL: url, TEAM_ACTOR: actor, GIT_TERMINAL_PROMPT: '0' },
  };
}
