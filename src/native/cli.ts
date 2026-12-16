import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { execute } from './client.js';
import type { Request } from './contracts.js';

const help = `Usage: anyswarm [swarm] <action> [run] [options]
  start "goal" [--agents 2]       Start peers in the current directory and return a run ID
  create "goal"                   Create an empty run
  spawn <run> [--agents 1] ["additional instructions"]
  list [run] [--watch]            Discover runs here or monitor a run (JSON lines)
  inspect <run> --member a1       Inspect latest response and current working changes
  send <run> [--member a1] "message"   Omit member to update the shared goal
  interrupt <run> --member a1     Interrupt a turn, preserving the session where supported
  stop <run> --member a1          Release a member
  close <run>                     End all members and retain the local record
  swarm mcp                       Serve tools over stdio
Options for start/create:
  --backend codex|pi|orca|sandbox  Default codex. Sandbox uses private project snapshots
  --max-agents 6 --model <name> --time 30m --max-tokens <total>
For start/create/spawn: --workspace shared|worktree (default shared, local writes are live)
For spawn/send/interrupt/stop/close: --request-id <key> to retry in the same run.
Run only in a trusted project. Existing files can change. Stopping does not revert edits.`;

function duration(text: string) {
  const match = /^(\d+)(ms|s|m|h)$/.exec(text);
  if (!match) throw new Error('Expected --time such as 30s, 30m or 1h');
  return Number(match[1]) * ({ ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[match[2]]!);
}

export async function runSwarm(args: string[]) {
  if (!args.length || args[0] === '--help' || args[0] === 'help') return console.log(help);
  if (args[0] === 'mcp' && args.length === 1) return (await import('./mcp.js')).serveMcp();
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    agents: { type: 'string' }, member: { type: 'string' }, backend: { type: 'string' },
    workspace: { type: 'string' }, model: { type: 'string' }, 'max-agents': { type: 'string' },
    time: { type: 'string' }, 'max-tokens': { type: 'string' }, 'request-id': { type: 'string' },
    watch: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) return console.log(help);
  const action = positionals.shift() as Request['action'];
  const request: Request = { action };
  if (action === 'create' || action === 'start') request.goal = positionals.shift();
  else {
    request.run = positionals.shift();
    if (action === 'spawn' || action === 'send') request.message = positionals.shift();
  }
  if (positionals.length || (values.watch && (action !== 'list' || !request.run)))
    throw new Error('Unexpected argument. See anyswarm swarm --help');
  request.member = values.member;
  request.model = values.model;
  request.backend = values.backend as Request['backend'];
  request.workspace = values.workspace as Request['workspace'];
  request.requestId = values['request-id'];
  if (values.time !== undefined) request.timeMs = duration(values.time);
  if (values.agents !== undefined) request.count = Number(values.agents);
  if (values['max-agents'] !== undefined) request.maxAgents = Number(values['max-agents']);
  if (values['max-tokens'] !== undefined) request.maxTokens = Number(values['max-tokens']);
  do {
    const result = await execute(request);
    console.log(JSON.stringify(result));
    if (!values.watch || result.status !== 'open') break;
    await delay(1000);
  } while (true);
}
