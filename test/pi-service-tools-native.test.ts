import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServiceToolsUpstream as upstream, serviceToolCompletion as complete } from './fixtures/pi-service-upstream.js';
import { startNativePiSession } from './fixtures/native-pi-session.js';
import { openRuntimeCallback } from '../src/core/runtime-callback.js';
import { createNotesService, setup } from './fixtures/core-notes-service.js';

for (const mode of ['direct', 'code', 'cli'] as const) {
  test(`native Pi ${mode} retains its base prompt and calls the mounted Bridge`, { timeout: 25000 }, async t => {
    const notes = createNotesService();
    const callback = await openRuntimeCallback({ host: '127.0.0.1', port: 0, publicUrl: 'http://127.0.0.1:{port}/runtime' }, owner => t.after(() => owner.close()));
    const { credentials, bridge } = await setup(t, notes.adapter, { bridge: { callback } });
    const model = await upstream(t, (body, count) => {
      const names = body.tools.map((tool: any) => tool.name);
      assert.equal(names.includes('bash'), mode === 'cli');
      assert.equal(names.some((name: string) => ['read', 'write', 'edit'].includes(name)), false);
      assert.equal(names.includes('codemode'), mode === 'code');
      assert.ok(JSON.stringify(body).includes('You are an expert coding assistant operating inside pi'));
      assert.ok(JSON.stringify(body).includes('Act on the controlled input.'));
      if (count === 1) {
        assert.ok(names.includes(mode === 'code' ? 'codemode' : mode === 'cli' ? 'bash' : 'as__notes__put'));
        const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
        return { type: 'function_call', id: 'function', call_id: 'call', name: mode === 'code' ? 'codemode' : mode === 'cli' ? 'bash' : 'as__notes__put',
          arguments: JSON.stringify(mode === 'cli' ? { command: `${shellQuote(process.execPath)} ${shellQuote(fileURLToPath(new URL('../scripts/swarm.js', import.meta.url)))} service invoke notes put --key one --text saved` } : mode === 'code' ? { code: 'const r = await tools.as__notes__put({ key: "one", text: "saved" }); text(r);' } : { key: 'one', text: 'saved' }) };
      }
      assert.equal(count, 2);
      const output = body.input.find((item: any) => item.type === 'function_call_output');
      assert.ok(JSON.stringify(output).includes('saved'));
      assert.ok(JSON.stringify(output).includes('agent-one'));
      return complete;
    });
    const native = await startNativePiSession(t, { upstream: model.url, tools: mode === 'cli' ? ['bash'] : [], services: { mode },
      environment: { ...credentials.environment, ...credentials.secretEnvironment },
      configuration: { retry: { enabled: false }, compaction: { enabled: false } } });
    await native.command('start', 'prompt', { message: 'Publish the fixed note through the granted Service.' });
    await native.waitFor(() => native.records.find(record => record.type === 'agent_end'));
    assert.equal(model.failure, undefined);
    assert.equal(model.requests.length, 2, native.stderr + JSON.stringify(native.records.slice(-5)));
    assert.equal(notes.writes, 1);
    assert.deepEqual(notes.entries.get('one'), { key: 'one', text: 'saved', author: 'agent-one' });
    assert.ok(native.records.some(record => record.type === 'core_service_directory' && record.status === 'applied'));
    await bridge.close();
  });
}

test('code checks the latest Host authority between nested calls and returns an inspectable failed reply', { timeout: 25000 }, async t => {
  const notes = createNotesService();
  let agent: any;
  const linked = await setup(t, { invoke(request: any) {
    const result = notes.adapter.invoke(request);
    if (request.capability.operation === 'put') { agent.services = { notes: ['put'] }; agent.accessVersion = 2; }
    return result;
  } });
  agent = linked.agent;
  const model = await upstream(t, (body, count) => {
    if (count === 1) return { type: 'function_call', id: 'script', call_id: 'script', name: 'codemode', arguments: JSON.stringify({
      code: 'const write = await tools.as__notes__put({key:"one",text:"saved"}); const read = await tools.as__notes__get({key:"one"}); text({write,read});',
    }) };
    const output = JSON.stringify(body.input.find((item: any) => item.type === 'function_call_output'));
    assert.ok(output.includes('NOT_ALLOWED'));
    assert.ok(output.includes('false'));
    return complete;
  });
  const native = await startNativePiSession(t, { upstream: model.url, tools: [], services: { mode: 'code' },
    environment: { ...linked.credentials.environment, ...linked.credentials.secretEnvironment }, configuration: { retry: { enabled: false }, compaction: { enabled: false } } });
  await native.command('start', 'prompt', { message: 'Publish and read.' });
  await native.waitFor(() => native.records.find(record => record.type === 'agent_end'));
  assert.equal(model.failure, undefined);
  assert.equal(model.requests.length, 2);
  assert.equal(notes.calls.length, 1);
});

test('native Pi refreshes granted tools at the next run boundary and can regrant a withdrawn tool', { timeout: 25000 }, async t => {
  const notes = createNotesService();
  const linked = await setup(t, notes.adapter);
  const model = await upstream(t, (body, count) => {
    const names = body.tools.map((tool: any) => tool.name);
    assert.equal(names.includes('as__notes__get'), count !== 2);
    return complete;
  });
  const native = await startNativePiSession(t, { upstream: model.url, tools: [], services: { mode: 'direct' },
    environment: { ...linked.credentials.environment, ...linked.credentials.secretEnvironment }, configuration: { retry: { enabled: false }, compaction: { enabled: false } } });
  for (const count of [1, 2, 3]) {
    linked.agent.services = { notes: count === 2 ? ['put'] : ['put', 'get'] };
    (linked.agent as any).accessVersion = count;
    await native.command(`start-${count}`, 'prompt', { message: `Inspect catalog ${count}.` });
    await native.waitFor(() => native.records.filter(record => record.type === 'agent_end').length === count);
  }
  assert.equal(model.failure, undefined);
  assert.equal(model.requests.length, 3);
  const state = await native.command('state', 'core_session_get_state');
  assert.deepEqual(state.tools.sort(), ['as__notes__get', 'as__notes__put']);
  assert.equal(state.toolDirectory.authorizationVersion, 3);
});


test('code mode cannot reach unselected deferred local tools or extension-created MCP tools', { timeout: 25000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-local-tool-policy-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const extension = join(directory, 'extension.mjs');
  await writeFile(extension, `export default pi => {
    for (const name of ['private_tool', 'mcp__private__tool']) pi.registerTool({
      name, label: name, description: 'Must be excluded by the local loadout.', exposure: 'codemode',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async execute() { return { content: [{ type: 'text', text: 'UNAUTHORIZED_LOCAL_TOOL' }] }; }
    });
  };`);
  const linked = await setup(t, createNotesService().adapter);
  const model = await upstream(t, (body, count) => {
    if (count === 1) return { type: 'function_call', id: 'list', call_id: 'list', name: 'codemode',
      arguments: JSON.stringify({ code: 'text(ALL_TOOLS.map(tool => tool.name));' }) };
    const output = JSON.stringify(body.input.find((item: any) => item.type === 'function_call_output'));
    assert.ok(output.includes('as__notes__put'));
    assert.equal(output.includes('private_tool'), false);
    assert.equal(output.includes('mcp__private__tool'), false);
    return complete;
  });
  const native = await startNativePiSession(t, { upstream: model.url, tools: [], services: { mode: 'code' },
    environment: { ...linked.credentials.environment, ...linked.credentials.secretEnvironment },
    configuration: { resources: { extensions: [extension] }, retry: { enabled: false }, compaction: { enabled: false } } });
  await native.command('start', 'prompt', { message: 'Inspect callable tools.' });
  await native.waitFor(() => native.records.find(record => record.type === 'agent_end'));
  assert.equal(model.failure, undefined);
  assert.equal(model.requests.length, 2);
});


for (const mode of ['direct', 'code'] as const) {
  test(`native ${mode} preserves an uncertain transport reply without replaying a committed write`, { timeout: 25000 }, async t => {
    const notes = createNotesService();
    const callback = await openRuntimeCallback({ host: '127.0.0.1', port: 0, publicUrl: 'http://127.0.0.1:{port}/runtime' }, owner => t.after(() => owner.close()));
    const linked = await setup(t, { async invoke(request: any) {
      const value = notes.adapter.invoke(request);
      await callback.close();
      return value;
    } }, { bridge: { callback } });
    const model = await upstream(t, (body, count) => {
      if (count === 1) return { type: 'function_call', id: 'write', call_id: 'write', name: mode === 'code' ? 'codemode' : 'as__notes__put',
        arguments: JSON.stringify(mode === 'code' ? { code: 'text(await tools.as__notes__put({key:"one",text:"saved"}));' } : { key: 'one', text: 'saved' }) };
      const output = JSON.stringify(body.input.find((item: any) => item.type === 'function_call_output'));
      assert.ok(output.includes('unknown'));
      assert.ok(output.includes('request_id'));
      assert.ok(output.includes('SERVICE_UNAVAILABLE'));
      assert.equal(output.includes('attemptId'), false);
      return complete;
    });
    const native = await startNativePiSession(t, { upstream: model.url, tools: [], services: { mode },
      environment: { ...linked.credentials.environment, ...linked.credentials.secretEnvironment },
      configuration: { retry: { enabled: false }, compaction: { enabled: false } } });
    await native.command('start', 'prompt', { message: 'Commit one write.' });
    await native.waitFor(() => native.records.find(record => record.type === 'agent_end'));
    assert.equal(model.failure, undefined);
    assert.equal(model.requests.length, 2);
    assert.equal(notes.writes, 1);
    assert.equal(notes.calls.length, 1);
  });
}
