import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startNativePiSession } from './fixtures/native-pi-session.js';
import { createPiSessionStderrReader } from '../scripts/pi-session-diagnostics.js';

function* streamFrames(number: number, item: any, chunkSize: number) {
  const frame = (type: string, fields: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
  const response = { id: `resp_stream_${number}`, object: 'response', model: 'k3', status: 'completed',
    output: [item], usage: { input_tokens: 20, output_tokens: 20, total_tokens: 40 } };
  yield frame('response.created', { response: { ...response, status: 'in_progress', output: [] } });
  yield frame('response.output_item.added', { output_index: 0,
    item: item.type === 'function_call' ? { ...item, arguments: '' } : { ...item, content: [] } });
  const text = item.type === 'function_call' ? item.arguments : item.content[0].text;
  for (let offset = 0; offset < text.length; offset += chunkSize) {
    yield frame(item.type === 'function_call' ? 'response.function_call_arguments.delta' : 'response.output_text.delta', {
      item_id: item.id, output_index: 0, content_index: 0, delta: text.slice(offset, offset + chunkSize),
    });
  }
  if (item.type === 'function_call') yield frame('response.function_call_arguments.done', {
    item_id: item.id, output_index: 0, arguments: item.arguments,
  });
  yield frame('response.output_item.done', { output_index: 0, item });
  yield frame('response.completed', { response });
}

async function streamingUpstream(t: any, choose: (number: number, body: any) => any, chunkSize = 512) {
  const requests: any[] = [];
  let failure: unknown;
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.url, '/v1/responses');
      assert.equal(request.method, 'POST');
      const chunks = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        assert.ok(bytes <= 2 * 1024 * 1024, 'Local fixture request exceeds its bound');
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push(body);
      const item = choose(requests.length, body);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const frame of streamFrames(requests.length, item, chunkSize)) {
        if (response.destroyed) return;
        if (!response.write(frame)) await new Promise<void>(resolve => {
          const ready = () => { response.off('drain', ready); response.off('close', ready); resolve(); };
          response.once('drain', ready); response.once('close', ready);
        });
      }
      response.end();
    } catch (error) {
      failure = error;
      if (!response.headersSent) response.writeHead(400);
      response.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, requests, get failure() { return failure; } };
}

function textItem(id: string, text: string) {
  return { type: 'message', id, role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }] };
}

test('native Pi streams large tool arguments through stdout backpressure and continues the same Session', { timeout: 25000 }, async t => {
  const source = '// bounded long-code fixture\n'.repeat(5000).slice(0, 130 * 1024);
  const toolArguments = { path: 'streamed.ts', content: source };
  const answer = 'The complete tool result is preserved. '.repeat(1024);
  const upstream = await streamingUpstream(t, (number, body) => {
    if (number === 1) return { type: 'function_call', id: 'fc_stream', call_id: 'call_stream', name: 'write',
      arguments: JSON.stringify(toolArguments) };
    const result = body.input.find((item: any) => item.type === 'function_call_output' && item.call_id === 'call_stream');
    assert.equal(typeof result?.output, 'string', 'The real tool result must reach the next model request');
    if (number === 2) return textItem('msg_stream', answer);
    assert.equal(number, 3, 'Only one follow-up request is authorized by this fixture');
    assert.ok(JSON.stringify(body.input).includes('SECOND_INPUT'));
    return textItem('msg_next', 'SECOND_TURN_OK');
  });
  const native = await startNativePiSession(t, { upstream: upstream.url,
    configuration: { tools: ['write'], compaction: { enabled: false }, retry: { enabled: false } } });
  const sessionId = (await native.command('initial-state', 'get_state')).sessionId;
  let wireBytes = 0;
  native.child.stdout.on('data', chunk => { wireBytes += chunk.length; });
  native.child.stdout.pause();
  t.after(() => native.child.stdout.resume());
  native.send({ id: 'long-stream', type: 'prompt', message: 'Write the complete controlled source.' });
  // Keep the pipe unread until Pi has finished the tool and requested its next response.
  // The old bridge exceeds 8 MiB here from repeated partial argument snapshots.
  await native.waitFor(() => upstream.requests.length === 2);
  assert.ok(native.child.stdout.readableLength > 0, 'The paused stdout pipe must contain unread bytes');
  native.child.stdout.resume();
  await native.waitFor(() => native.records.find(record => record.type === 'agent_settled'));
  assert.equal(upstream.failure, undefined);
  assert.equal(native.child.exitCode, null, native.stderr);
  assert.equal((await readFile(join(native.directory, 'streamed.ts'), 'utf8')), source);
  assert.equal(native.records.find(record => record.id === 'long-stream')?.data.disposition, 'started');

  const toolMessage = native.records.find(record => record.type === 'message_end' && record.message?.role === 'assistant' &&
    record.message?.content?.some((part: any) => part.type === 'toolCall'));
  assert.deepEqual(toolMessage.message.content.find((part: any) => part.type === 'toolCall').arguments, toolArguments);
  const toolStart = native.records.find(record => record.type === 'tool_execution_start');
  const toolEnd = native.records.find(record => record.type === 'tool_execution_end');
  assert.deepEqual(toolStart.args, toolArguments);
  assert.equal(toolEnd.toolCallId, toolStart.toolCallId);
  assert.equal(toolEnd.isError, false);
  assert.equal(typeof toolEnd.result.content[0].text, 'string');

  const message = native.records.findLast(record => record.type === 'message_end' && record.message?.role === 'assistant');
  assert.equal(message.message.content[0].text, answer);
  const deltas = native.records.filter(record => record.type === 'message_update');
  assert.ok(deltas.length > 50, 'The fixture must exercise many native incremental updates');
  for (const delta of deltas) {
    assert.deepEqual(Object.keys(delta).sort(), ['assistantMessageEvent', 'messageId', 'type']);
    assert.deepEqual(Object.keys(delta.assistantMessageEvent).sort(), ['contentIndex', 'delta', 'type']);
    assert.equal(delta.assistantMessageEvent.type, 'text_delta');
    assert.equal(delta.assistantMessageEvent.contentIndex, 0);
    assert.equal(delta.messageId, message.messageId);
  }
  assert.equal(deltas.map(record => record.assistantMessageEvent.delta).join(''), answer);
  assert.ok(wireBytes < 2 * 1024 * 1024, `IPC output must remain proportional to complete content: ${wireBytes} bytes`);
  t.diagnostic(`Native Pi ${native.records.find(record => record.type === 'core_session_ready').version}: ${Buffer.byteLength(JSON.stringify(toolArguments))} tool-argument bytes, ${deltas.length} text deltas, ${wireBytes} IPC bytes through settlement`);
  const messages = await native.command('stored-messages', 'core_session_get_messages');
  assert.equal(messages.messages.find((entry: any) => entry.role === 'assistant' &&
    entry.content.some((part: any) => part.type === 'toolCall')).id, toolMessage.messageId);
  assert.equal(messages.messages.findLast((entry: any) => entry.role === 'assistant').id, message.messageId);

  await native.command('second-input', 'prompt', { message: 'SECOND_INPUT' });
  await native.waitFor(() => native.records.filter(record => record.type === 'agent_settled').length === 2);
  assert.equal((await native.command('continued-state', 'get_state')).sessionId, sessionId);
  assert.equal(native.records.findLast(record => record.type === 'message_end').message.content[0].text, 'SECOND_TURN_OK');
  assert.equal(upstream.requests.length, 3);
  assert.equal(upstream.failure, undefined);
  native.child.stdin.end();
});

for (const stderrPrefix of ['', 'PRIVATE_PROGRESS: ', 'PRIVATE_PROGRESS: '.repeat(40)]) {
  test(`a genuinely overfull native stdout queue preserves its diagnostic after ${stderrPrefix.length} unterminated stderr bytes`, { timeout: 25000 }, async t => {
    const privateMarker = 'PRIVATE_STREAM_BODY_MUST_NOT_ENTER_DIAGNOSTICS';
    const text = (privateMarker + ' ').repeat(Math.ceil(9 * 1024 * 1024 / (privateMarker.length + 1)));
    const upstream = await streamingUpstream(t, number => {
      assert.equal(number, 1);
      return textItem('msg_overflow', text);
    }, 4096);
    let extensions: string[] = [];
    if (stderrPrefix) {
      const resources = await mkdtemp(join(tmpdir(), 'anyswarm-stderr-prefix-'));
      t.after(() => rm(resources, { recursive: true, force: true }));
      const extension = join(resources, 'progress.mjs');
      await writeFile(extension, `export default () => { process.stderr.write(${JSON.stringify(stderrPrefix)}); };\n`);
      extensions = [extension];
    }
    const native = await startNativePiSession(t, { upstream: upstream.url,
      configuration: { tools: [], compaction: { enabled: false }, retry: { enabled: false }, resources: { extensions } } });
    const workerErrors: any[] = [];
    const readStderr = createPiSessionStderrReader(record => workerErrors.push(record));
    readStderr(Buffer.from(native.stderr));
    native.child.stderr.on('data', readStderr);
    native.child.stdout.pause();
    t.after(() => native.child.stdout.resume());
    const exited = once(native.child, 'exit');
    native.send({ id: 'bounded-overflow', type: 'prompt', message: 'Exercise the bounded local stream.' });
    const [code, signal] = await exited;
    assert.equal(code, 1);
    assert.equal(signal, null);
    assert.ok(native.stderr.startsWith(stderrPrefix));
    const diagnostic = native.stderr.slice(stderrPrefix.length);
    assert.ok(Buffer.byteLength(diagnostic) < 512, 'Overflow diagnostics must be bounded');
    assert.equal(native.stderr.includes(privateMarker), false);
    const records = diagnostic.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(records.length, 1);
    assert.equal(records[0].code, 'PI_SESSION_OUTPUT_OVERFLOW');
    assert.equal(records[0].limitBytes, 8 * 1024 * 1024);
    assert.ok(records[0].queuedBytes + records[0].recordBytes > records[0].limitBytes);
    assert.ok(records[0].queuedBytes <= records[0].limitBytes);
    assert.ok(records[0].recordBytes < 8192, 'The overflow must be queued incremental data, not one huge frame');
    assert.equal(workerErrors.length, 1);
    assert.equal(workerErrors[0].type, 'worker_error');
    assert.match(workerErrors[0].message, /^PI_SESSION_OUTPUT_OVERFLOW:/);
    assert.equal(workerErrors[0].message.includes(privateMarker), false);
    assert.equal(workerErrors[0].message.includes('PRIVATE_PROGRESS'), false);
    t.diagnostic(`Overflow: ${records[0].queuedBytes} queued bytes + ${records[0].recordBytes} next-record bytes; diagnostic ${Buffer.byteLength(diagnostic)} bytes after ${stderrPrefix.length} private stderr bytes`);
    assert.equal(upstream.failure, undefined);
    assert.equal(upstream.requests.length, 1);
  });
}
