// A native client talks only to a local deterministic model endpoint and the original notice shim.
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
let wire = '';
for await (const b of process.stdin) wire += b;
const p = JSON.parse(wire),
  home = join(p.work, 'native-home');
await mkdir(home, { recursive: true });
const requests = [],
  sent = [];
let lastTool;
const server = createServer(async (req, res) => {
  if (!req.url.endsWith('/responses')) {
    res.writeHead(404).end();
    return;
  }
  let data = '';
  for await (const b of req) data += b;
  const body = JSON.parse(data);
  requests.push(body);
  if (requests.length > 4) {
    res.writeHead(400).end();
    return;
  }
  const ns = body.tools?.find((t) => t.type === 'namespace' && t.name === 'mcp__infrastructure');
  const tool = body.tools?.find((t) => t.name?.includes('probe')) ?? ns?.tools?.find((t) => t.name === 'probe');
  if (tool) lastTool = tool.name;
  const hasReturn = JSON.stringify(body.input).includes('base-text');
  const item = hasReturn
    ? {
        type: 'message',
        id: 'msg-' + requests.length,
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'observed', annotations: [] }],
      }
    : {
        type: 'function_call',
        id: 'fc-' + requests.length,
        call_id: 'call-' + requests.length,
        name: lastTool,
        ...(ns ? { namespace: ns.name } : {}),
        arguments: '{}',
        status: 'completed',
      };
  if (!lastTool && !hasReturn) {
    res.writeHead(400).end('No configured probe tool');
    return;
  }
  const response = {
    id: 'response-' + requests.length,
    object: 'response',
    created_at: 1,
    model: 'native-test',
    status: 'completed',
    output: [item],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const ev of [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...item, status: 'in_progress', ...(hasReturn ? { content: [] } : { arguments: '' }) },
    },
    ...(hasReturn
      ? [
          {
            type: 'response.output_text.delta',
            item_id: item.id,
            output_index: 0,
            content_index: 0,
            delta: 'observed',
          },
        ]
      : []),
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ])
    res.write('event: ' + ev.type + '\ndata: ' + JSON.stringify(ev) + '\n\n');
  res.end();
  sent.push(item);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const address = server.address();
const config = [
  'project_doc_max_bytes=0',
  'agents.enabled=false',
  'model_provider="fidelity"',
  'model="native-test"',
  'model_reasoning_effort="medium"',
  'web_search="disabled"',
  'analytics.enabled=false',
  'approval_policy="never"',
  '[model_providers.fidelity]',
  'name="Controlled local fidelity probe"',
  'base_url="http://127.0.0.1:' + address.port + '/v1"',
  'wire_api="responses"',
  'env_key="FIDELITY_LOCAL_KEY"',
  'request_max_retries=0',
  'stream_max_retries=0',
  '[mcp_servers.infrastructure]',
  'command="node"',
  'args=' +
    JSON.stringify([
      join(process.env.AGENSH_REF, 'core/agent/mcp/notice_shim.cjs'),
      '--',
      process.execPath,
      join(import.meta.dirname, 'mcp-server.cjs'),
    ]),
  '[mcp_servers.infrastructure.tools.probe]',
  'approval_mode="approve"',
  '[mcp_servers.infrastructure.env]',
  'BOARD_SERVICE_URL=' + JSON.stringify(process.env.BOARD_SERVICE_URL),
  'AGENT_NAME="worker2"',
].join('\n');
await writeFile(join(home, 'config.toml'), config);
const binary =
  process.env.FIDELITY_CODEX ||
  execFileSync(
    'find',
    [
      execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim() + '/@openai',
      '-name',
      'codex',
      '-type',
      'f',
      '-path',
      '*/bin/*',
    ],
    { encoding: 'utf8' },
  )
    .trim()
    .split('\n')[0];
const child = spawn(
  binary,
  [
    'exec',
    '--json',
    '--skip-git-repo-check',
    '--ephemeral',
    '--sandbox',
    'read-only',
    '-C',
    p.work,
    'Call the infrastructure probe tool once, read the reply and finish.',
  ],
  {
    cwd: p.work,
    env: {
      HOME: home,
      CODEX_HOME: home,
      PATH: process.env.PATH,
      FIDELITY_LOCAL_KEY: 'controlled-not-an-upstream-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  },
);
let output = '',
  errors = '';
child.stdout.on('data', (b) => (output += b));
child.stderr.on('data', (b) => (errors += b));
const guard = setTimeout(() => child.kill('SIGTERM'), 30000);
try {
  const [exit] = await once(child, 'close');
  clearTimeout(guard);
  await writeFile(join(p.work, 'native-requests.json'), JSON.stringify(requests, null, 2));
  await writeFile(join(p.work, 'native-stdout.jsonl'), output);
  await writeFile(join(p.work, 'native-stderr.log'), errors);
  if (exit !== 0) throw Error('Native reference client failed ' + exit + ': ' + errors.slice(-1200));
  const next = requests.find((r) => JSON.stringify(r.input).includes('base-text'));
  if (!next) throw Error('Native client never forwarded tool return');
  const observed = JSON.stringify(next.input);
  const nativeEvents = output
    .trim()
    .split('\n')
    .map((t) => JSON.parse(t));
  const nativeMessageKinds = [
    ...(observed.includes(p.input.marker) ? ['direct-message'] : []),
    ...(observed.includes('board-' + p.input.marker) ? ['board-gist'] : []),
  ];
  if (observed.includes(p.input.group)) throw Error('Group notice reached the current turn');
  console.log(
    JSON.stringify({
      nativeMessageKinds,
      toolContent: [
        'base-text',
        ...(observed.includes(p.input.marker) ? [p.input.marker] : []),
        ...(observed.includes('board-' + p.input.marker) ? ['board-' + p.input.marker] : []),
      ],
      turns: nativeEvents.filter((e) => e.type === 'turn.started').length,
      raw: {
        client: 'codex',
        variant: 'native-Codex controlled-endpoint',
        requestCount: requests.length,
        declaredTool: lastTool,
        modelInput: next.input,
        nativeEvents,
        clientPathHash: await import('node:crypto').then(({ createHash }) =>
          readFile(binary).then((b) => createHash('sha256').update(b).digest('hex')),
        ),
      },
    }),
  );
} finally {
  clearTimeout(guard);
  child.kill('SIGTERM');
  server.closeAllConnections();
  server.close();
}
