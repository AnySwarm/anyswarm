import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAnySwarmCommand } from '../scripts/anyswarm-arguments.js';

test('installed host selects applications while explicit protocols retain their dispatch', () => {
  assert.deepEqual(parseAnySwarmCommand([]), { command: 'tui' });
  assert.equal((parseAnySwarmCommand(['code']) as {harness:string}).harness, 'code');
  assert.deepEqual(parseAnySwarmCommand(['autoresearch', '--prompt', 'search']), {
    command: 'harness', harness: 'autoresearch', mode: 'foreground', prompt: 'search',
    configPath: undefined, outputRoot: undefined, lifetime: undefined, interaction: undefined, cwd: undefined,
  });
  assert.equal((parseAnySwarmCommand(['--harness', 'notes', '--mode', 'rpc']) as {mode:string}).mode, 'rpc');
  assert.deepEqual(parseAnySwarmCommand(['run', './harness.ts', '--prompt', 'a']), { command:'run', entryPath:'./harness.ts', args:['--prompt','a'] });
  assert.deepEqual(parseAnySwarmCommand(['eject', 'example', '--dir', './copy']), { command:'eject', application:'example', directory:'./copy' });
  assert.throws(() => parseAnySwarmCommand(['init']));
});
