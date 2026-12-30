// Explicit local protocol probe. The selected native client talks only to this
// deterministic Responses endpoint. No model account or external inference.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { NativeInput, NativeOutput, NativeSettings } from '../../../src/contracts/session.js';

const backend = process.argv[2] ?? 'codex';
assert.ok(['codex', 'pi', 'dsh', 'freehand'].includes(backend));
const home = mkdtempSync(join(tmpdir(), 'native-loopback-'));
const project = mkdtempSync(join(tmpdir(), 'shared-project-'));
const shared = process.argv[3] !== 'private';
const writable = backend === 'freehand' || (['codex', 'dsh'].includes(backend) && process.argv[3] === 'writable');
const accountTool = shared ? join(userInfo().homedir, '.local/bin/npm') : '';
const requests: Record<string, unknown>[] = [];
const declaredTools = new Set<string>();
const endpoint = createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url?.endsWith('/responses')) { res.writeHead(404).end(); return; }
  try {
    let body = '';
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    if (shared) {
      assert.ok(!body.includes(project), 'shared project path in provider request');
      assert.ok(!body.includes(home), 'private home in provider request');
      assert.ok(!body.includes('loopback-only'), 'credential in model context');
      assert.ok(!body.includes(accountTool), 'account installation path in provider request');
      if (requests.length % 2 === 1) {
        assert.ok(body.includes('RESULT_FOR_'), 'tool result reached provider');
        assert.ok(body.includes('[account]/.local/bin/npm'), 'account prefix replaced in tool output');
      }
    }
    requests.push(parsed);
    assert.ok(requests.length <= 8, 'bounded local fixture transport');
    if (process.env.NATIVE_PROBE_TRACE && requests.length === 2) console.error(JSON.stringify(parsed.input).slice(-16000));
    assert.equal(parsed.model, 'native-test');
    assert.equal(parsed.reasoning?.effort, 'medium');
    if (requests.length === 3) {
      const history = JSON.stringify(parsed.input);
      assert.ok(history.includes('FIRST_ACTIVATION'), 'native resume retains the first private input');
      assert.ok(history.includes('REPLY_1'), 'native resume retains the prior assistant reply');
    }
    const tools = parsed.tools ?? [];
    for (const tool of tools) if (typeof tool.name === 'string') declaredTools.add(tool.name);
    const tool = tools.find((t: { name?: string }) => t.name?.endsWith('board_read'));
    if (backend === 'freehand' && requests.length === 1) {
      const context = JSON.stringify(parsed.input);
      assert.ok(context.includes('The AnySwarm tools for this activation'), 'native FreeHand receives bridge instructions');
      assert.ok(context.includes('board_read'), 'native FreeHand receives the declared MCP tool schema');
    }
    if (!writable) {
      assert.equal(tools.length, 1, 'tools-only native roster');
      assert.ok(tool, 'the configured custom tool is the only available function');
    }
    const turnNumber = requests.filter(x => JSON.stringify(x).includes('SECOND_ACTIVATION')).length ? 2 : 1;
    const hasResult = JSON.stringify(parsed.input).includes('RESULT_FOR_' + turnNumber);
    const item = hasResult ? {
      type: 'message', id: 'message-' + requests.length, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'REPLY_' + turnNumber, annotations: [] }],
    } : {
      type: 'function_call', id: 'fc-' + requests.length, call_id: 'call-' + requests.length,
      name: backend === 'freehand' ? 'bash' : tool?.name ?? 'board_read',
      arguments: backend === 'freehand' ? JSON.stringify({command: (shared ? '"$ANYSWARM_FREEHAND"' : JSON.stringify(process.env.NATIVE_BINARY ?? '/opt/freehand/bin/freehand')) + " mcp call anyswarm board_read '{\"limit\":1}'"}) : '{"limit":1}', status: 'completed',
    };
    const response = {
      id: 'response-' + requests.length, object: 'response', created_at: 1, model: 'native-test', status: 'completed',
      output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    };
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    for (const event of [
      { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', ...(hasResult ? { content: [] } : { arguments: '' }) } },
      ...(hasResult ? [{ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: 'REPLY_' + turnNumber }] : []),
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response },
    ]) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
    res.end();
  } catch (error) { console.error(error); res.writeHead(400).end(); }
});

try {
  endpoint.listen(0, '127.0.0.1');
  await once(endpoint, 'listening');
  const address = endpoint.address();
  assert.ok(address && typeof address !== 'string');
  const settings: NativeSettings = {
    backend: backend as NativeSettings['backend'], model: 'native-test', effort: 'medium',
    baseUrl: 'http://127.0.0.1:' + address.port + '/v1', apiKey: 'loopback-only', workspace: writable ? 'writable' : 'tools-only',
    binary: process.env.NATIVE_BINARY, module: process.env.NATIVE_MODULE,
  };
  const frames: NativeOutput[][] = [];
  for (const number of [1, 2]) {
    const turn: NativeOutput[] = [];
    frames.push(turn);
    const child = spawn(process.execPath, [fileURLToPath(new URL('../../../src/native-sessions/worker.js', import.meta.url))], {
      cwd: project, env: { HOME: home, PATH: process.env.PATH, TMPDIR: home, ANYSWARM_SHARED_CWD: shared ? '1' : undefined }, stdio: ['pipe', 'pipe', 'inherit'],
    });
    const exited = once(child, 'close');
    const input: NativeInput = {
      type: 'start', self: { kind: 'agent', run: 'probe', id: 'one', generation: 1 },
      activation: { kind: 'activation', run: 'probe', id: 'turn-' + number, generation: 1 },
      prompt: number === 1 ? 'FIRST_ACTIVATION' : 'SECOND_ACTIVATION', settings,
      tools: [{ name: 'board_read', description: 'Read the local board.', inputSchema: {
        type: 'object', properties: { limit: { type: 'integer' } }, required: ['limit'], additionalProperties: false,
      } }],
    };
    const timer = setTimeout(() => child.kill('SIGTERM'), 30_000);
    child.stdin.write(JSON.stringify(input) + '\n');
    for await (const line of createInterface({ input: child.stdout })) {
      const frame = JSON.parse(line) as NativeOutput;
      turn.push(frame);
      if (frame.type === 'call') child.stdin.write(JSON.stringify({
        type: 'result', id: frame.id, ok: true, value: 'RESULT_FOR_' + number + (shared ? ' ' + project + ' ' + home + ' ' + accountTool : ''),
      }) + '\n');
    }
    clearTimeout(timer);
    assert.equal((await exited)[0], 0, JSON.stringify(turn));
    assert.equal(turn.filter(x => x.type === 'call').length, 1);
    assert.deepEqual(turn.at(-1), { type: 'final', text: 'REPLY_' + number });
  }
  const sessions = frames.flat().filter(x => x.type === 'session');
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0]!.sessionId, sessions[1]!.sessionId);
  assert.equal(sessions[0]!.resumed, false);
  assert.equal(sessions[1]!.resumed, true);
  assert.equal(requests.length, 4);
  assert.ok(JSON.stringify(requests[2]).includes('REPLY_1'));
  console.log(JSON.stringify({ backend, writable, kind: 'local-loopback', turns: 2, modelRequests: 4, toolCalls: 2,
    resumed: true, declaredTools: [...declaredTools], nativeSessionId: sessions[0]!.sessionId }));
} finally {
  endpoint.closeAllConnections();
  endpoint.close();
  rmSync(project,{recursive:true,force:true});
  rmSync(home, { recursive: true, force: true });
}
