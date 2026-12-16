import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const args = [fileURLToPath(new URL('../scripts/anyswarm.js', import.meta.url)), 'swarm', 'mcp'];
const server = (home: string) => new StdioClientTransport({
  command: process.execPath, args, cwd: join(home, 'project'), env: { HOME: home },
});

test('Codex, Claude Code and Pi expose the same swarm strategies and share host entry points', async () => {
  const json = async (path: string) => JSON.parse(await readFile(path, 'utf8'));
  const catalog = await json('.agents/plugins/marketplace.json');
  const entry = catalog.plugins.find(p => p.name === 'anyswarm');
  const folder = entry.source.path;
  const plugin = await json(join(folder, '.codex-plugin/plugin.json'));
  const claude = await json(join(folder, '.claude-plugin/plugin.json'));
  assert.equal(claude.name, entry.name);
  const pi = await json('plugins/pi/package.json');
  assert.ok(pi.keywords.includes('pi-package'));
  assert.deepEqual(pi.pi, { extensions: ['./index.ts'], skills: ['./skills'] });
  assert.equal(plugin.name, entry.name);
  const skill = await readFile(join(folder, plugin.skills, 'swarm/SKILL.md'), 'utf8');
  assert.match(skill, /^---\nname: swarm\n/);
  const piSkill = await readFile('plugins/pi/skills/swarm/SKILL.md', 'utf8');
  for (const recipe of ['free', 'review', 'repair', 'compare']) {
    for (const body of [skill, piSkill]) assert.ok(body.includes('**' + recipe + '**'));
  }
  const mcp = await json(join(folder, plugin.mcpServers));
  assert.deepEqual(mcp.mcpServers.anyswarm, { command: 'anyswarm', args: args.slice(1) });
});

test('MCP advertises lifecycle tools and rejects privilege or action overrides', { timeout: 15_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'anyswarm-mcp-'));
  const cwd = join(home, 'project');
  await mkdir(cwd);
  const client = new Client({ name: 'native-tools-test', version: '1' });
  t.after(async () => {
    await client.close();
    await rm(home, { recursive: true, force: true });
  });
  await client.connect(server(home));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'swarm_close', 'swarm_create', 'swarm_inspect', 'swarm_interrupt', 'swarm_list',
    'swarm_send', 'swarm_spawn', 'swarm_start', 'swarm_stop',
  ]);
  for (const tool of tools) assert.equal(tool.inputSchema.additionalProperties, false);
  for (const [name, input] of [
    ['swarm_list', { action: 'close' }],
    ['swarm_create', { goal: 'x', cwd: '/' }],
    ['swarm_create', { goal: 'x', command: 'echo' }],
    ['swarm_create', { goal: 'x', maxTokens: 0 }],
    ['swarm_start', { goal: ' ' }],
    ['swarm_spawn', { run: 'a'.repeat(24), count: 1.5 }],
    ['swarm_stop', { run: 'a'.repeat(24) }],
    ['swarm_send', { message: 'missing run' }],
  ]) {
    const result = await client.callTool({ name, arguments: input });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Invalid arguments/);
  }
  const result = await client.callTool({ name: 'swarm_list' });
  assert.ok(!result.isError);
  assert.deepEqual(result.structuredContent, { cwd: await realpath(cwd), runs: [] });
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
});

test('MCP refuses to expose controller tools to a swarm member', () => {
  const result = spawnSync(process.execPath, args, {
    encoding: 'utf8', timeout: 10_000, env: { ...process.env, ANYSWARM_MEMBER: 'a1' },
  });
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /cannot serve controller tools/);
});

test('an empty run outlives its MCP connection and accepts follow-ups from a new client', { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'anyswarm-reconnect-'));
  await mkdir(join(home, 'project'));
  const connect = async () => {
    const client = new Client({ name: 'reconnect-test', version: '1' });
    await client.connect(server(home));
    return client;
  };
  let client = await connect();
  let run: string | undefined;
  t.after(async () => {
    if (run) await client.callTool({ name: 'swarm_close', arguments: { run } }).catch(() => {});
    await client.close();
    await rm(home, { recursive: true, force: true });
  });
  const call = async (name: string, args: object) => {
    const reply = await client.callTool({ name, arguments: args });
    assert.ok(!reply.isError, reply.content[0].text);
    return reply.structuredContent;
  };
  const created = await call('swarm_create', { goal: 'Empty controller only', timeMs: 20_000 });
  run = created.run;
  assert.deepEqual(created.members, []);
  await client.close();
  client = await connect();
  const update = { run, requestId: 'steer-once', message: 'Use the updated goal' };
  assert.equal((await call('swarm_send', update)).revision, 1);
  assert.equal((await call('swarm_send', update)).revision, 1);
  assert.equal((await call('swarm_list', { run })).revision, 1);
  assert.equal((await call('swarm_close', { run })).status, 'closed');
  run = undefined;
});

test('stdio handles malformed frames, negotiation, ping and unknown calls without emitting notification replies', () => {
  const input = [
    '{',
    { jsonrpc: '2.0', id: 0, method: 'tools/list' },
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-06-18', clientInfo: { name: 'test', version: '1' }, capabilities: {},
    } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', method: 'tools/call', params: { name: 'swarm_close' } },
    { jsonrpc: '2.0', id: 'ping', method: 'ping' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'constructor' } },
    { jsonrpc: '2.0', id: 3, method: 'fake' },
  ].map(frame => typeof frame === 'string' ? frame : JSON.stringify(frame)).join('\n') + '\n';
  const result = spawnSync(process.execPath, args, { input, encoding: 'utf8', timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr);
  const replies = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(replies.map(r => r.id), [null, 0, 1, 'ping', 2, 3]);
  assert.equal(replies[0].error.code, -32700);
  assert.ok(replies[1].error);
  assert.equal(replies[2].result.protocolVersion, '2025-06-18');
  assert.deepEqual(replies[3].result, {});
  assert.equal(replies[4].error.code, -32602);
  assert.equal(replies[5].error.code, -32601);
});
