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

test('the launcher loads the ordinary collaboration configurations without experiment fixture requirements', async t => {
  const { builtinConfiguration } = await import('../scripts/anyswarm-harnesses.js');
  const environment = {
    ANYSWARM_MODEL_URL: 'http://127.0.0.1:1/v1/responses',
    ANYSWARM_LEAD_WORKER_GITEA_ORIGIN: 'http://127.0.0.1:1', ANYSWARM_LEAD_WORKER_GITEA_OWNER: 'test', ANYSWARM_LEAD_WORKER_GITEA_ADMIN_TOKEN: 'test',
    ANYSWARM_PEERMESH_GITEA_ORIGIN: 'http://127.0.0.1:1', ANYSWARM_PEERMESH_GITEA_OWNER: 'test', ANYSWARM_PEERMESH_GITEA_TOKEN: 'test',
    ANYSWARM_PEERMESH_MATTERMOST_ORIGIN: 'http://127.0.0.1:1', ANYSWARM_PEERMESH_MATTERMOST_TEAM_ID: 'test', ANYSWARM_PEERMESH_MATTERMOST_TOKEN: 'test',
    ANYSWARM_PEERMESH_BOARD_MYSQL_DSN: 'mysql://test@127.0.0.1:1/test', ANYSWARM_PEERMESH_BOARD_SOURCE: process.cwd(),
  };
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  Object.assign(process.env, environment);
  t.after(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  for (const name of ['messages', 'peermesh', 'substrate', 'lead-worker']) {
    const config = await builtinConfiguration(name);
    assert.equal(typeof config.image, 'string', name);
    assert.ok(config.sandbox, name);
    assert.ok(config.models, name);
    assert.equal(config.models.default.upstream.url, 'http://127.0.0.1:1/v1/responses');
  }
});
