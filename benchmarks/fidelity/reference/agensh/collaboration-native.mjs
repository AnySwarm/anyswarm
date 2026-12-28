// Actual upstream router, Unix ACP bridge, adapter and native Codex process.
import { createServer } from 'node:http';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile, stat, symlink, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
let wire = '';
for await (const b of process.stdin) wire += b;
const p = JSON.parse(wire);
const dist = process.env.AGENSH_ROUTER_DIST;
const { Dispatcher } = await import(pathToFileURL(join(dist, 'dispatcher.js')));
const { EventStore } = await import(pathToFileURL(join(dist, 'state.js')));
const { BoardClient } = await import(pathToFileURL(join(dist, 'board_client.js')));
const { ACPSocketChannel } = await import(pathToFileURL(join(dist, 'acp_socket_channel.js')));
const { MattermostListener } = await import(pathToFileURL(join(dist, 'listeners/mattermost/listener.js')));
const run = (...args) => execFileSync(args[0], args.slice(1), { encoding: 'utf8', timeout: 60000 });
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const requests = [],
  answers = [],
  logs = [];
let sawContribution = false,
  executed = false;
const server = createServer(async (req, res) => {
  if (!req.url.endsWith('/responses')) {
    res.writeHead(404).end();
    return;
  }
  let data = '';
  for await (const b of req) data += b;
  const body = JSON.parse(data);
  requests.push(body);
  if (requests.length > 8) {
    res.writeHead(400).end();
    return;
  }
  const input = JSON.stringify(body.input);
  sawContribution ||= input.includes(p.contribution);
  const commandTool =
    body.tools?.find((t) => t.name === 'exec_command') ??
    body.tools
      ?.find((t) => t.type === 'namespace' && t.name === 'functions')
      ?.tools?.find((t) => t.name === 'exec_command');
  const ns = body.tools?.find((t) => t.type === 'namespace' && t.tools?.includes(commandTool));
  let item;
  if (!executed) {
    if (!sawContribution || !commandTool) {
      res.writeHead(400).end('Missing actual public contribution or native shell tool');
      return;
    }
    const sha = input.match(new RegExp(p.contribution + '\\s+([0-9a-f]{40})'))?.[1];
    if (!sha) {
      res.writeHead(400).end('Missing public Git object');
      return;
    }
    const code =
      'from pathlib import Path\np=Path("converter.py")\ns=p.read_text().replace(' +
      JSON.stringify('return text\n') +
      ', ' +
      JSON.stringify('return normalize(text).replace("<b>", "**").replace("</b>", "**")\n') +
      ', 1)\np.write_text(s)';
    const mergeCode =
      'import json,os,urllib.request,urllib.error,time\nbase=os.environ["GITEA_HOST"]+"/api/v1/repos/team/main"\ndef post(path,data):\n req=urllib.request.Request(base+path,data=json.dumps(data).encode(),headers={"Authorization":"token "+os.environ["GITEA_TOKEN"],"Content-Type":"application/json"})\n with urllib.request.urlopen(req)as r:return json.load(r)if r.status!=200 or r.readable()else {}\npull=post("/pulls",{"head":"continue-peer","base":"main","title":"Continue peer conversion evidence"})\nreq=urllib.request.Request(base+"/pulls/"+str(pull["number"])+"/merge",data=json.dumps({"Do":"merge"}).encode(),headers={"Authorization":"token "+os.environ["GITEA_TOKEN"],"Content-Type":"application/json"})\nfor attempt in range(20):\n try:\n  with urllib.request.urlopen(req)as r: print("MERGED_PR="+str(pull["number"]),r.status)\n  break\n except urllib.error.HTTPError as e:\n  detail=e.read().decode();print("MERGE_RETRY=",e.code,detail)\n  if e.code!=405 or attempt==19:raise\n  time.sleep(.25)';
    const quote = (text) => "'" + text.replaceAll("'", "'\\''") + "'";
    const cmd =
      'set -eu\ncd /work/main\ngit fetch origin\ngit cat-file -e ' +
      sha +
      '^{commit}\nprintf "FETCHED_OBJECT=' +
      sha +
      '\\n"\n' +
      (p.cherryPick ? 'git cherry-pick ' + sha + '\n' : '') +
      'python3 -c ' +
      quote(code) +
      '\npython3 -c \'import converter; print(converter.convert("<B>X</B>"))\'\ngit add converter.py\ngit commit -m "Continue peer conversion evidence"\ngit push origin HEAD:refs/heads/continue-peer\npython3 -c ' +
      quote(mergeCode) +
      '\n';
    item = {
      type: 'function_call',
      id: 'fc-' + requests.length,
      call_id: 'call-' + requests.length,
      name: commandTool.name,
      ...(ns ? { namespace: ns.name } : {}),
      arguments: JSON.stringify({ cmd, workdir: '/work/main', max_output_tokens: 2000 }),
      status: 'completed',
    };
    executed = true;
  } else
    item = {
      type: 'message',
      id: 'msg-' + requests.length,
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: 'continued public contribution', annotations: [] }],
    };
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
      item: { ...item, status: 'in_progress', ...(item.type === 'message' ? { content: [] } : { arguments: '' }) },
    },
    ...(item.type === 'message'
      ? [
          {
            type: 'response.output_text.delta',
            item_id: item.id,
            output_index: 0,
            content_index: 0,
            delta: 'continued public contribution',
          },
        ]
      : []),
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ])
    res.write('event: ' + ev.type + '\ndata: ' + JSON.stringify(ev) + '\n\n');
  res.end();
  answers.push(item);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = server.address().port;
const native = join(p.work, 'native');
const home = join(native, 'state/home'),
  workspace = join(native, 'work'),
  socketdir = join(native, 'socket');
for (const folder of [home, workspace, socketdir, join(native, 'state'), join(native, 'archive')])
  await mkdir(folder, { recursive: true });
await writeFile(
  join(home, '.gitconfig'),
  '[credential]\n helper = store\n[user]\n name = ' +
    p.identity.username +
    '\n email = ' +
    p.identity.username +
    '@agensh.local\n',
);
await writeFile(
  join(home, '.git-credentials'),
  p.giturl.replace('http://', 'http://' + p.identity.username + ':' + p.identity.gitea_token + '@') + '\n',
);
await writeFile(
  join(workspace, 'AGENTS.md'),
  'You are ' + p.identity.worker + '. Read public peer evidence and continue the conversion work.\n',
);
await writeFile(join(native, 'identity.json'), JSON.stringify(p.identity));
// The predecessor's private native thread is deliberately absent from this new HOME.
await mkdir(join(home, '.codex'), { recursive: true });
await writeFile(
  join(home, '.codex/config.toml'),
  [
    'project_doc_max_bytes=0',
    'model_provider="agensh"',
    'model="native-test"',
    'model_reasoning_effort="medium"',
    'web_search="disabled"',
    'approval_policy="never"',
    'analytics.enabled=false',
    'sandbox_mode="danger-full-access"',
    '[model_providers.agensh]',
    'name="Controlled local reference"',
    'base_url="http://127.0.0.1:' + port + '/v1"',
    'wire_api="responses"',
    'env_key="CODEX_PROVIDER_API_KEY"',
    'request_max_retries=0',
    'stream_max_retries=0',
  ].join('\n'),
);
const authenticated = p.giturl.replace(
  'http://',
  'http://' + p.identity.username + ':' + p.identity.gitea_token + '@',
);
run('git', 'clone', '--branch', 'main', authenticated + '/team/main.git', join(workspace, 'main'));
run('git', '-C', join(workspace, 'main'), 'remote', 'set-url', 'origin', p.giturl + '/team/main.git');
const binary =
  process.env.FIDELITY_CODEX ||
  run('find', run('npm', 'root', '-g').trim() + '/@openai', '-name', 'codex', '-type', 'f', '-path', '*/bin/*')
    .trim()
    .split('\n')[0];
const shortDir = '/tmp/af-' + Math.random().toString(16).slice(2);
await symlink(socketdir, shortDir);
const name = 'anyswarm-fidelity-native-' + Math.random().toString(16).slice(2);
let state, channel, listener, listenerTask, reply;
const controller = new AbortController();
try {
  const args = [
    'run',
    '-d',
    '--pull=never',
    '--name',
    name,
    '--label',
    'anyswarm.fidelity=native-reference',
    '--network',
    'host',
    '--memory=2g',
    '--cpus=2',
    '--pids-limit=256',
    '--tmpfs',
    '/private-archive:rw,noexec,nosuid,nodev,mode=0700,size=128m',
    '-v',
    native + ':/probe',
    '-v',
    workspace + ':/work',
    '-v',
    process.env.AGENSH_REF + ':/source:ro',
    '-v',
    binary + ':/usr/local/bin/codex-wrapped:ro',
    '--entrypoint',
    '/usr/local/bin/python3',
  ];
  const env = {
    HOME: '/probe/state/home',
    CODEX_HOME: '/probe/state/home/.codex',
    AGENT_HOME: '/probe/state',
    AGENT_WORKSPACE: '/work',
    ACP_CHILD_UID: '1000',
    ACP_CHILD_GID: '1000',
    ACP_IDENTITY_FILE: '/probe/identity.json',
    ACP_TRAJECTORY_DIR: '/private-archive',
    AGENT_NAME: p.identity.worker,
    AGENT_HARNESS: 'codex',
    HARNESS_VERSION: run(binary, '--version').trim().split(' ').at(-1),
    LLM_MODEL: 'native-test',
    REASONING_EFFORT: 'medium',
    CODEX_PROVIDER_API_KEY: 'controlled-local-only',
    GITEA_HOST: p.giturl,
    GITEA_ORG: 'team',
    REPOS: 'main',
    BOARD_SERVICE_URL: p.boardurl,
    BOARD_IDS: 'team',
    PYTHONPATH: '/source/core/common:/source/core/agent',
    AGENT_SHUTDOWN_ARCHIVE_IGNORED: 'false',
  };
  for (const [k, v] of Object.entries(env)) args.push('-e', k + '=' + v);
  args.push(
    'anyswarm-fidelity-agensh-native:python313',
    '/source/core/agent/acp_bridge.py',
    '/probe/socket/worker.sock',
    '1000',
    '1000',
    '--',
    '/usr/local/bin/python3',
    '/source/core/agent/codex/acp.py',
  );
  run('docker', ...args);
  for (let n = 0; n < 100; n++) {
    try {
      await stat(join(socketdir, 'worker.sock'));
      break;
    } catch {
      await delay(100);
    }
  }
  state = new EventStore(process.env.MYSQL_DSN, p.identity.username);
  await state.ensureSchema();
  await state.resetWorkerQueues(p.identity.worker, p.identity.username, p.identity.wake_created_at ?? 0, ['team']);
  listener = new MattermostListener({
    agent: p.identity.worker,
    username: p.identity.username,
    state,
    baseUrl: p.mmurl,
    token: p.identity.mattermost_token,
    initialLookbackMs: 600000,
    onError: (e) => logs.push(String(e)),
  });
  listenerTask = listener.run({ signal: controller.signal });
  await delay(1000);
  const livePost = await fetch(p.mmurl + '/api/v4/posts', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + p.peer.mattermost_token, 'content-type': 'application/json' },
    body: JSON.stringify({ channel_id: p.dmChannel, message: p.dmText }),
  });
  if (!livePost.ok) throw Error('Live DM failed ' + livePost.status);
  // Wait for genuine Mattermost catch-up to persist the peer's DM.
  let queued = [];
  for (let n = 0; n < 200; n++) {
    queued = await state.pendingDirectMessages(p.identity.worker);
    if (
      queued.some((r) => r.payload.summary.includes(p.dmMarker) || JSON.stringify(r.payload).includes(p.dmMarker))
    )
      break;
    await delay(100);
  }
  if (!queued.length)
    throw Error('Actual Mattermost DM never reached original EventStore: ' + JSON.stringify(logs));
  channel = new ACPSocketChannel({
    socketPath: join(shortDir, 'worker.sock'),
    cwd: '/work',
    signal: controller.signal,
    reconnectBackoffMs: [100, 200],
    onLog: (level, msg, e) => logs.push({ level, msg, error: String(e ?? '') }),
  });
  const board = new BoardClient({ baseUrl: p.boardurl, agent: p.identity.worker, boardIds: ['team'] });
  const dispatcher = new Dispatcher({
    agent: p.identity.worker,
    username: p.identity.username,
    groupMessageDirectory: p.work,
    state,
    channel,
    board,
    onLog: (e) => logs.push(e),
  });
  const tick = await Promise.race([
    dispatcher.tick(),
    new Promise((_, reject) => {
      const t = setTimeout(() => reject(Error('Native ACP turn timeout')), 60000);
      t.unref();
    }),
  ]);
  await writeFile(join(p.work, 'collaboration-native-requests.json'), JSON.stringify(requests, null, 2));
  if (!requests.length) throw Error('Original dispatcher did not reach native model: ' + JSON.stringify(logs));
  const observed = requests.map((r) => JSON.stringify(r.input));
  const toolResults = requests.flatMap((r) =>
    r.input.filter((x) => x.type === 'function_call_output').map((x) => JSON.stringify(x.output)),
  );
  const publicInputs = requests.flatMap((r) =>
    r.input
      .filter((x) => x.type === 'message')
      .flatMap((x) => x.content ?? [])
      .map((x) => x.text ?? ''),
  );
  const publicRead = publicInputs.some(
    (s) => s.includes('==== SHARED CONTEXT') && s.split('==== END SHARED CONTEXT')[0].includes(p.contribution),
  );
  reply = {
    nativeRead: publicRead,
    privateRead: publicInputs.some((s) => s.includes(p.dmMarker)),
    fetched: toolResults.some(
      (s) => s.includes('Process exited with code 0') && s.includes('FETCHED_OBJECT=' + p.commit),
    ),
    nativeChanged: toolResults.some((s) => s.includes('MERGED_PR=')),
    requestCount: requests.length,
    raw: {
      variant: 'original Agensh router and ACP bridge with native Codex controlled-endpoint',
      tick,
      logs,
      requests,
      answers,
      dmEvents: queued.map((r) => r.payload),
      nativeHomeInitiallyFresh: true,
    },
  };
} finally {
  controller.abort();
  if (channel) await channel.close();
  if (listenerTask) await listenerTask.catch(() => {});
  if (state) await state.close();
  try {
    run('docker', 'stop', '--time', '15', name);
  } catch {}
  try {
    await writeFile(
      join(p.work, 'collaboration-worker.log'),
      (() => {
        const r = spawnSync('docker', ['logs', name]);
        return Buffer.concat([r.stdout, r.stderr]);
      })(),
    );
  } catch {}
  try {
    run('docker', 'rm', '--force', '--volumes', name);
  } catch {}
  await unlink(shortDir);
  server.closeAllConnections();
  server.close();
  const remaining = spawnSync('docker', ['inspect', name]);
  if (remaining.status === 0) throw Error('Native worker container remains');
  if (reply)
    reply.raw.nativeReleased = {
      containerRemoved: true,
      socketAliasRemoved: await stat(shortDir).then(
        () => false,
        () => true,
      ),
    };
}

console.log(JSON.stringify(reply));
