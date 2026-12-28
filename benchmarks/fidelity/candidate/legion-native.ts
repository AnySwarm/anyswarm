import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sessionProfile, type SessionEvent } from '@anyswarm/core/sessions';
import type { Handle } from '@anyswarm/core/build';
import { SharedMain, git } from '../../../examples/swarm-program/expressiveness/reference/legion/repository.js';
import { Team, teamTools } from '../../../examples/swarm-program/expressiveness/reference/legion/team.js';
import { teamLocal } from '../../../examples/swarm-program/expressiveness/reference/legion/local.js';
import { names } from './legion-seats.js';
import { runCommand } from './legion-repo.js';
import { readSettings } from './legion-settings.js';
import { controlledResponses, prompts, replies, type Decision } from './loopback.js';
import { page } from './legion-board.js';
import type { Packet, Sample } from '../model.js';

type Task = {
  instruction: string;
  ablationPath: string;
  authors: string[];
  actions: { initial: Record<string, string>; continuation: Record<string, string>; final: string };
};
type Received = { name: string; phase: string; round: number; reason: string; messages: number[] };

/** Translate the common, trusted fixture's legion-tool invocations to declared
 * SessionTools. Every file edit and build still goes through native Pi bash. */
export function actions(command: string) {
  const commands: Decision[] = [];
  const shell = (s: string) => {
    const text = s
      .trim()
      .replace(/^set -eu;\s*/, '')
      .replace(/;$/, '');
    if (text) commands.push({ name: 'bash', args: { command: 'set -eu; ' + text } });
  };
  let at = 0;
  for (const match of command.matchAll(/legion-tool ([\w.]+) --json '([^']*)';?/g)) {
    shell(command.slice(at, match.index));
    const name = match[1].replace('.', '_');
    if (!teamTools.some((t) => t.name === name)) throw Error('Unmapped tool ' + name);
    commands.push({ name, args: JSON.parse(match[2]) });
    at = match.index + match[0].length;
  }
  shell(command.slice(at));
  return commands;
}

export async function nativeTeam({ work, input }: Packet): Promise<Sample> {
  const module = process.env.FIDELITY_PI_MODULE;
  if (!module)
    return { blocked: 'Provide native Pi 1.5.0 via FIDELITY_PI_MODULE', events: [], raw: { missing: 'Pi' } };
  const pkg = JSON.parse(await readFile(join(module, '../../package.json'), 'utf8'));
  if (pkg.version !== '1.5.0' || pkg.name !== '@earendil-works/pi-coding-agent')
    return { blocked: 'Unexpected Pi version', events: [], raw: { version: pkg.version } };
  const task = input as Task;
  let now = 0;
  const calls: unknown[] = [],
    trace: SessionEvent[] = [],
    received: Received[] = [];
  const repo = await SharedMain.create(work, names);
  const promptsForTeam = await readSettings(work);
  for (const dir of repo.directories.values()) await writeFile(join(dir, 'REFERENCE.md'), task.instruction);
  const team = new Team({
    names,
    repository: repo,
    now: () => now,
    prompts: promptsForTeam,
    onCall: ({ subject, operationId, op, input }, actor, value) =>
      calls.push({ actor, subject, operationId, op, input, value, at: now }),
  });
  const interactions = new Map<string, { decisions: Decision[]; outputs: unknown[] }>();
  const finals = new Map<string, { sync: boolean; sameHead: boolean; stdout: unknown }>();
  const provider = await controlledResponses(
    async (req) => {
      const latest: Received = JSON.parse(prompts(req).at(-1) ?? '');
      const { name, phase, reason } = latest;
      const key = JSON.stringify([name, phase, reason, latest.round]);
      let state = interactions.get(key);
      if (!state) {
        received.push(latest);
        const sequence =
          phase === 'final'
            ? task.actions.final
            : reason === 'start'
              ? task.actions.initial[name]
              : task.actions.continuation[name];
        state = { decisions: actions(sequence), outputs: [] };
        interactions.set(key, state);
      } else {
        const last = replies(req).at(-1);
        if (!last) throw Error('Missing observed tool response');
        const previous = state.decisions[state.outputs.length];
        state.outputs.push(typeof previous !== 'string' && previous.name === 'bash' ? last.text : last.value);
      }
      const decision = state.decisions[state.outputs.length];
      if (decision) return decision;
      if (phase === 'final') {
        const dir = repo.directory(name);
        const head = await git(dir, 'rev-parse', 'HEAD');
        const sync = state.outputs[0] as { ok: boolean; head: string };
        finals.set(name, {
          sync: sync.ok && sync.head === head,
          sameHead: head === (await git(repo.remote, 'rev-parse', 'main')),
          stdout: state.outputs.at(-1),
        });
      }
      return 'done';
    },
    64,
    false,
  );
  const profile = sessionProfile({
    environment: teamLocal(join(work, 'native'), team, repo),
    settings: {
      backend: 'pi',
      workspace: 'writable',
      model: 'native-test',
      effort: 'medium',
      module,
      instructions: promptsForTeam.team + '\n' + task.instruction,
      apiKey: 'controlled-private-local',
      baseUrl: provider.baseUrl,
    },
    tools: teamTools,
    observe: (event) => trace.push(event),
  });
  let handle: Handle | undefined;
  const raw = { version: pkg.version, provider: provider.trace, calls, trace, received };
  const failure = (message: string) => ({ events: [], raw, records: [] as string[], inconclusive: message });
  const limit = Date.now() + 120_000;
  async function settle(h: Handle) {
    do {
      await team.advance(h);
      if (provider.trace.errors.length) throw Error(provider.trace.errors[0]);
      const snap = await h.snapshot();
      if (team.loop.status().state === 'done') return;
      if ((snap.state as { quiescent?: boolean }).quiescent) {
        await delay(0);
        await team.advance(h);
        return;
      }
      await delay(50);
    } while (Date.now() < limit);
    throw Error('No terminal Worker receipt in the controlled interval');
  }
  let problem: string | undefined;
  try {
    handle = await team.start(profile, 150_000);
    await settle(handle);
    now = team.loop.timing.quiet;
    await settle(handle);
    now = team.loop.timing.work;
    await settle(handle);
    if (team.loop.status().state !== 'done') throw Error('Team did not finish all turns');
  } catch (e) {
    problem = e instanceof Error ? e.message : 'Native team did not settle';
  } finally {
    if (handle && team.loop.status().state !== 'done') await handle.stop({ requestId: 'cleanup' });
    await provider.close();
  }
  if (!handle) return failure(problem ?? 'Worker failed');
  const report = await handle.result();
  const records = [Buffer.from(await handle.exportRecord()).toString('utf8')];
  const graph = await git(repo.remote, 'log', '--pretty=%H %P %an %T');
  const info = { ...raw, report, graph, interactions: [...interactions], finals: [...finals] };
  const wake = received
    .filter((r) => r.reason.startsWith('wake:'))
    .map((r) => ({
      actor: r.name,
      kind: r.phase,
      round: r.round,
      why: r.reason,
      counted: r.round !== received.find((f) => f.name === r.name && f.reason === 'start')?.round,
      messages: r.messages,
    }));
  const peer = received.find((r) => r.name === task.authors[1] && r.reason.startsWith('wake:'));
  const read =
    peer && interactions.get(JSON.stringify([peer.name, peer.phase, peer.reason, peer.round]))?.outputs[0];
  if (problem || !read || !finals.size)
    return { ...failure(problem ?? 'No received peer input or final output'), raw: info, records };
  const peerMessages = page(read as Parameters<typeof page>[0]).messages;
  const finalStates = Object.fromEntries(
    Object.entries(team.loop.status().agents).map(([name, p]) => [name, p.final]),
  );
  const result = {
    members: received
      .filter((r) => r.reason === 'start')
      .map((r) => r.name)
      .sort(),
    wake,
    peerMessages,
    finals: [...finals.keys()].sort().map((actor) => ({ actor, ...finals.get(actor) })),
    finalStates,
  };
  const review = join(work, 'clean');
  await git(work, 'clone', '--no-local', repo.remote, review);
  const tree = await git(review, 'rev-parse', 'HEAD^{tree}');
  const files: Record<string, string> = {};
  for (const file of (await git(review, 'ls-files')).split('\n'))
    files[file] = await readFile(join(review, file), 'utf8');
  const before = await runCommand(review, './compile.sh'),
    normal = await runCommand(review, './executable');
  await unlink(join(review, task.ablationPath));
  await unlink(join(review, 'executable'));
  const after = await runCommand(review, './compile.sh'),
    ablated = await runCommand(review, './executable');
  const delivery = {
    tree,
    files,
    independentBuild: before.exit,
    independentExit: normal.exit,
    independentStdout: normal.stdout,
    ablatedBuild: after.exit,
    ablatedExit: ablated.exit,
    ablatedError: ablated.stderr.match(/(\w+Error):/)?.[1] ?? null,
  };
  return {
    events: [
      { key: 'nativeInteraction', value: result },
      { key: 'nativeDelivery', value: delivery },
    ],
    raw: { ...info, before, normal, after, ablated },
    records,
  };
}
