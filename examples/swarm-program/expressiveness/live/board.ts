import { defineSwarm } from '@anyswarm/core/build';
import { boardProgram, passiveBoard } from '../board.js';
import { initial, limits, object, request, text } from '../common.js';
import { legionProgram } from '../legion.js';
import { operation, type Trial } from './trial.js';

export const boardTools = [
  operation('board', 'read', 'Read all board entries, including their trusted authors and operation IDs.'),
  operation('board', 'write', 'Publish one entry to the shared board.', { text: { type: 'string' } }),
];
const exchange = [
  'Your first input is a private fragment. Call board_write once with exactly that fragment.',
  'Use board_read to find another author’s original fragment. Read again if needed. Originals have no plus sign.',
  'Call board_write with your fragment, a literal +, then the peer fragment. Do not add spaces or publish anything else.',
].join(' ');
const files = [
  'Return the complete board_read result to your model context before making the combination.',
  'If using a code tool, print the unmodified tool result and end the code call before writing.',
  'During the first turn also use the shell to save exactly your combination to result.txt with no trailing newline.',
  'End that turn with READY. In the second turn use the shell to read the same result.txt.',
  'Verify that it matches your previous combination. Write its lowercase SHA-256 hex digest to receipt.txt and',
  'return only that digest. Never write the board in the second turn.',
].join(' ');

export function exchangeTrial(mode: 'pair' | 'board', fragments: readonly string[]): Trial {
  const pair = mode === 'pair';
  const first = boardProgram(fragments);
  const program = !pair ? first.program : defineSwarm<null>({
    name: 'two-turn-exchange',
    async setup(s) {
      await first.program.setup(s, null);
      for (const member of first.members)
        await s.activate(member, 'Second turn. Verify your prior work and return the digest.', request('resume-' + member.id));
    },
  });
  return {
    program,
    roles: { peer: {
      instructions: pair ? exchange + ' ' + files : exchange + ' End the turn once your combination is committed.',
      tools: boardTools, workspace: pair ? 'writable' : 'tools-only',
      ...(pair && { files: ['result.txt', 'receipt.txt'] }),
    } },
    managed: { board: passiveBoard },
    limits: { ...limits(fragments.length), maxQueue: 4, maxActivations: 4, turnMs: 180000 },
  };
}

export function liveLegion(withBoard: boolean): Trial {
  const { program } = legionProgram([[2, 5], [10, 4], [6, 13]], withBoard);
  return {
    program,
    roles: { peer: {
      workspace: 'tools-only', tools: withBoard ? boardTools : [],
      instructions: [
        'You work independently. Remember your private pair of values across turns. Reply only with one decimal integer each turn.',
        'In work round 1 use the first value and in work round 2 the second.',
        withBoard
          ? 'In each work round publish its number once via board_write as plain digits, then reply with it. In final, read all contributions via board_read and answer with the global maximum. Do not publish in final.'
          : 'In work rounds answer with that round’s number. In final answer with the maximum of your own two values.',
      ].join(' '),
    } },
    managed: withBoard ? { board: passiveBoard } : {},
    limits: { ...limits(3, 9), maxConcurrent: 2, turnMs: 120000 },
  };
}

/** A deployment fault will drop exactly one first-round write receipt. */
export function lostReplyTrial(fragments: readonly string[]): Trial {
  return {
    program: defineSwarm<null>({
      name: 'retry-after-uncertain-write',
      async setup(s) {
        const m = await s.mount('board', { adapter: 'board', ownership: 'owned', config: {} }, request('board'));
        for (const [i, value] of fragments.entries()) {
          const a = await s.spawn({ name: 'peer-' + i, profile: 'peer' }, request('peer-' + i));
          await s.bind(a, m, [{ topic: 'state', ops: ['read', 'write'] }], initial('grant-' + i));
          await s.activate(a, value, request('first-' + i));
          await s.activate(a, 'Check the committed entries and publish the follow-up now.', request('check-' + i));
        }
      },
    }),
    roles: { peer: {
      instructions: [
        'Your first input is a private string. Post it literally with board_write.',
        'If the result is UNKNOWN, retry the identical write to obtain the original receipt.',
        'End that first turn with the committed operation ID. On your second turn, read the board.',
        'Only after finding your original entry, post the string seen: immediately followed by its operation ID.',
        'Finish after that one new post.',
      ].join(' '),
      workspace: 'tools-only',
      tools: [boardTools[0], { ...boardTools[1], requestKey: input => text(object(input).text) }],
    } },
    managed: { board: passiveBoard }, limits: { ...limits(2, 4), maxQueue: 4, turnMs: 180000 },
  };
}
