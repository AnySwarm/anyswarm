// Explicitly use a real local CLI and an isolated, deterministic Responses endpoint.
// No model credentials or source checkout are needed by the CLI.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const home = mkdtempSync(join(tmpdir(), 'program-codex-home-'));
const codex = join(home, '.codex');
mkdirSync(codex, { mode: 0o700 });
let requests = 0;
const server = createServer((req, res) => {
  req.resume();
  if (req.method !== 'POST' || req.url !== '/v1/responses') {
    res.writeHead(404);
    res.end();
    return;
  }
  requests++;
  const item = {
    type: 'message',
    id: 'msg_local',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: JSON.stringify({ value: 'SWARM_OK' }), annotations: [] }],
  };
  const response = {
    id: 'resp_local',
    object: 'response',
    created_at: 1,
    model: 'local-test',
    status: 'completed',
    output: [item],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const event of [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
    {
      type: 'response.output_text.delta',
      item_id: item.id,
      output_index: 0,
      content_index: 0,
      delta: item.content[0].text,
    },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ])
    res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
  res.end();
});
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  writeFileSync(
    join(codex, 'config.toml'),
    `project_doc_max_bytes = 0
model="local-test"
model_provider="loopback"
[model_providers.loopback]
name="Local fixture"
base_url="http://127.0.0.1:${address.port}/v1"
wire_api="responses"
request_max_retries=0
stream_max_retries=0
`,
    { mode: 0o600 },
  );
  const child = spawn(process.execPath, [fileURLToPath(new URL('./codex-probe.js', import.meta.url))], {
    cwd: home,
    env: {
      HOME: home,
      CODEX_HOME: codex,
      PATH: process.env.PATH,
      CODEX_BIN: process.env.CODEX_BIN,
      ANYSWARM_M2_CODEX: '1',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const [exitCode] = await once(child, 'close');
  console.log(JSON.stringify({ transport: 'loopback', requests, exitCode }));
  assert.equal(exitCode, 0);
  assert.equal(requests, 1);
} finally {
  server.closeAllConnections();
  server.close();
  rmSync(home, { recursive: true, force: true });
}
