import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { startNativePiSession } from './fixtures/native-pi-session.js';
import { createNotesService, setup } from './fixtures/core-notes-service.js';

async function upstream(t: any, choose: (body: any, count: number) => any) {
  const requests: any[] = [];
  let failure: unknown;
  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push(body);
      const item = choose(body, requests.length);
      const result = { id: `response_${requests.length}`, object: 'response', model: 'k3', status: 'completed',
        output: [item], usage: { input_tokens: 20, output_tokens: 20, total_tokens: 40 } };
      const frame = (type: string, fields: any) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(frame('response.created', { response: { ...result, status: 'in_progress', output: [] } }) +
        frame('response.output_item.added', { output_index: 0, item: item.type === 'function_call' ? { ...item, arguments: '' } : { ...item, content: [] } }) +
        (item.type === 'function_call' ? frame('response.function_call_arguments.delta', { output_index: 0, item_id: item.id, delta: item.arguments }) :
          frame('response.output_text.delta', { output_index: 0, item_id: item.id, content_index: 0, delta: item.content[0].text })) +
        frame('response.output_item.done', { output_index: 0, item }) + frame('response.completed', { response: result }));
    } catch (error) { failure = error; response.writeHead(400); response.end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  return { requests, url: `http://127.0.0.1:${(server.address() as any).port}/v1`, get failure() { return failure; } };
}
const complete = { type: 'message', id: 'answer', role: 'assistant', status: 'completed',
  content: [{ type: 'output_text', text: 'SERVICE_VERIFIED', annotations: [] }] };

for (const mode of ['direct', 'code'] as const) {
  test(`native Pi ${mode} uses the real Bridge with no local tools and retains its base prompt`, { timeout: 25000 }, async t => {
    const notes = createNotesService();
    const { credentials, bridge } = await setup(t, notes.adapter);
    const model = await upstream(t, (body, count) => {
      const names = body.tools.map((tool: any) => tool.name);
      assert.equal(names.some((name: string) => ['bash', 'read', 'write', 'edit'].includes(name)), false);
      assert.ok(JSON.stringify(body).includes('You are an expert coding assistant operating inside pi'));
      assert.ok(JSON.stringify(body).includes('Act on the controlled input.'));
      if (count === 1) {
        assert.ok(names.includes(mode === 'code' ? 'codemode' : 'as__notes__put'));
        return { type: 'function_call', id: 'function', call_id: 'call', name: mode === 'code' ? 'codemode' : 'as__notes__put',
          arguments: JSON.stringify(mode === 'code' ? { code: 'const r = await tools.as__notes__put({ key: "one", text: "saved" }); text(r);' } : { key: 'one', text: 'saved' }) };
      }
      assert.equal(count, 2);
      const output = body.input.find((item: any) => item.type === 'function_call_output');
      assert.ok(JSON.stringify(output).includes('saved'));
      assert.ok(JSON.stringify(output).includes('agent-one'));
      return complete;
    });
    const native = await startNativePiSession(t, { upstream: model.url, tools: [], services: { mode },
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
