import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { postRules } from '../../../examples/swarm-program/expressiveness/reference/legion/board.js';
import { teamTools } from '../../../examples/swarm-program/expressiveness/reference/legion/team.js';
import type { Command } from '../../../examples/swarm-program/expressiveness/reference/legion/loop.js';
import { names, controlledSeats } from './legion-seats.js';

/** Read the literal deployment inputs, never the other side's compilation.
 * This narrow reader accepts the folded scalars in the version-locked YAML. */
export async function readSettings(work: string) {
  const team = await readFile(join(work, 'team.md'), 'utf8');
  const yaml = await readFile(join(work, 'team.yaml'), 'utf8');
  const folded = (depth: number, key: string) => {
    const lines = yaml.split('\n');
    const start = lines.indexOf(' '.repeat(depth) + key + ': >-');
    if (start === -1) throw Error('Missing Team prompt');
    const text = [];
    for (const line of lines.slice(start + 1)) {
      if (!line.startsWith(' '.repeat(depth + 2))) break;
      text.push(line.trim());
    }
    return text.join(' ');
  };
  const ordinary = folded(2, 'prompt');
  return { team, ordinary, first: ordinary, recovery: folded(2, 'resume_prompt'), final: folded(4, 'prompt') };
}

export async function settingsProbe(work: string) {
  const prompts = await readSettings(work);
  const { result, raw, records } = await controlledSeats(
    undefined,
    async ({ team, sent }) => {
      const later = (phase: Command['phase']) =>
        team.input({ phase, agent: names[0], at: 1_200_000, round: 2, kind: 'prompt', reason: '', messages: [] })
          .prompt;
      return {
        members: new Set(sent.map((r) => r.name)).size,
        tools: [
          ...new Set(
            teamTools.map((tool) =>
              tool.name.startsWith('local_workspace_')
                ? 'local_workspace.*'
                : tool.name.replace('message_board_', 'message_board.'),
            ),
          ),
        ],
        first: sent[0].input.prompt,
        ordinary: later('loop'),
        recovery: later('resume'),
        final: later('final'),
        turnTimeout: team.loop.timing.turn / 60000 + 'm',
        workDuration: team.loop.timing.work / 3600000 + 'h',
        untilFrom: 'first_turn',
        finalTimeout: team.loop.timing.final / 60000 + 'm',
        team: team.prompts.team,
        rules: {
          max_len: postRules.maxLength,
          min_post_gap: postRules.gapMs / 1000 + 's',
          max_posts: postRules.maxPosts,
          max_channels: postRules.maxChannels,
        },
      };
    },
    prompts,
  );
  return {
    events: [{ key: 'configuration', value: result }],
    raw: { ...raw, toolDeclarations: teamTools },
    records,
  };
}
