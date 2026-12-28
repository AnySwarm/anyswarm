import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFile, readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createHost } from '@anyswarm/core/run';
import { openRecord } from '@anyswarm/core/analysis';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { sessionProfile, localWorktree, type SessionEvent } from '@anyswarm/core/sessions';
import { collaborationProgram } from '../../../../examples/swarm-program/expressiveness/reference/agensh/program.js';
import { ContextBoard } from '../../../../examples/swarm-program/expressiveness/reference/agensh/board.js';
import {
  IdentityDirectory,
  api,
  type Identity,
} from '../../../../examples/swarm-program/expressiveness/reference/agensh/platform.js';
import { RunClock } from '../../../../examples/swarm-program/expressiveness/reference/agensh/control.js';
import { GitWorkspace } from '../../../../examples/swarm-program/expressiveness/reference/agensh/repository.js';
import {
  subscribeMessages,
  type MessagePost,
} from '../../../../examples/swarm-program/expressiveness/reference/agensh/mattermost.js';
import { EventInbox } from '../../../../examples/swarm-program/expressiveness/reference/agensh/delivery.js';
import { ServiceDeployment, command } from './services.js';
import type { Packet, Sample } from '../../model.js';
type ObjectValue = Record<string, unknown>;
function flatten(value: unknown): ObjectValue[] {
  return Array.isArray(value)
    ? value.flatMap((entry) => {
        const object = entry as ObjectValue;
        return [object, ...flatten(object.tools)];
      })
    : [];
}
function stream(
  res: ServerResponse,
  index: number,
  choice: { name: string; args: ObjectValue; nested: boolean } | string,
) {
  const final = typeof choice === 'string';
  const item = final
    ? {
        type: 'message',
        id: 'message-' + index,
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: choice, annotations: [] }],
      }
    : choice.nested
      ? {
          type: 'custom_tool_call',
          id: 'custom-' + index,
          call_id: 'call-' + index,
          namespace: 'functions',
          name: 'exec',
          input: 'text(await tools.' + choice.name + '(' + JSON.stringify(choice.args) + '));',
          status: 'completed',
        }
      : {
          type: 'function_call',
          id: 'function-' + index,
          call_id: 'call-' + index,
          name: choice.name,
          arguments: JSON.stringify(choice.args),
          status: 'completed',
        };
  const response = {
    id: 'response-' + index,
    object: 'response',
    created_at: 1,
    model: 'native-test',
    status: 'completed',
    output: [item],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: {
        ...item,
        status: 'in_progress',
        ...(final ? { content: [] } : choice.nested ? { input: '' } : { arguments: '' }),
      },
    },
    ...(final
      ? [
          {
            type: 'response.output_text.delta',
            item_id: item.id,
            output_index: 0,
            content_index: 0,
            delta: choice,
          },
        ]
      : []),
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response },
  ])
    res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
  res.end();
}
async function evaluate(directory: string, text: string) {
  return await command(
    'python3',
    ['-c', 'from converter import convert; import sys; print(convert(sys.argv[1]),end="")', text],
    { cwd: directory },
  );
}
export function continuationScript(hash: string) {
  return [
    'set -eu',
    'git clone "$AGENSH_GIT_URL/team/main.git" continuation',
    'cd continuation',
    'git config user.name "Replacement member"',
    'git config user.email replacement@swarm.local',
    'git fetch origin ' + hash,
    'git cat-file -e ' + hash + '^{commit}',
    'printf "FETCHED_OBJECT\\n"',
    'git checkout -b continuation ' + hash,
    "python3 - <<'PY'",
    'from pathlib import Path',
    'p=Path("converter.py")',
    'source=p.read_text()',
    "source=source.replace(\"    return text\\n\", \"    return normalize(text).replace('<b>', '**').replace('</b>', '**')\\n\", 1)",
    'p.write_text(source)',
    'PY',
    'git add converter.py',
    'git commit -m "Continue public conversion work"',
    'git push origin continuation',
    "python3 - <<'PY'",
    'import os,json,time,urllib.request,urllib.error',
    'base=os.environ["AGENSH_GIT_URL"]+"/api/v1/repos/team/main"',
    'headers={"Content-Type":"application/json","Authorization":"token "+os.environ["AGENSH_GIT_TOKEN"]}',
    'def post(path,body):',
    '    request=urllib.request.Request(base+path,data=json.dumps(body).encode(),headers=headers,method="POST")',
    '    with urllib.request.urlopen(request) as response:',
    '        payload=response.read()',
    '        return json.loads(payload) if payload else {}',
    'pr=post("/pulls",{"base":"main","head":"continuation","title":"Continue peer contribution"})',
    'for attempt in range(100):',
    '    try:',
    '        post("/pulls/"+str(pr["number"])+"/merge",{"Do":"merge","delete_branch_after_merge":False})',
    '        break',
    '    except urllib.error.HTTPError as error:',
    '        if error.code not in (405,409) or attempt == 99:',
    '            print(error.read().decode())',
    '            raise',
    '        time.sleep(0.1)',
    'print("MERGED_PR")',
    'PY',
  ].join('\n');
}
export async function handoverProbe(p: Packet): Promise<Sample> {
  const binary = process.env.FIDELITY_CODEX;
  if (!binary)
    return {
      events: [],
      raw: { dependency: 'FIDELITY_CODEX' },
      blocked: 'An explicit native Codex executable is required',
    };
  const deployment = new ServiceDeployment(join(p.work, 'services')),
    board = new ContextBoard(join(p.work, 'board.sqlite'), () => 0),
    inbox = new EventInbox(join(p.work, 'events.sqlite'));
  let identities: IdentityDirectory | undefined,
    subscription: Awaited<ReturnType<typeof subscribeMessages>> | undefined,
    handle: Awaited<ReturnType<ReturnType<typeof createHost>['start']>> | undefined;
  let result: Sample | undefined;
  const requests: ObjectValue[] = [],
    nativeEvents: SessionEvent[] = [],
    posts: MessagePost[] = [];
  let nativeRead = false,
    providerError = '';
  const provider = createServer(async (req, res) => {
    try {
      let body = '';
      for await (const chunk of req) body += chunk;
      const payload = JSON.parse(body) as ObjectValue;
      requests.push(payload);
      if (requests.length > 2) throw Error('Local native probe request bound exceeded');
      if (requests.length === 1) {
        const input = JSON.stringify(payload.input),
          match = input.match(/public contribution ([a-f0-9]{40})/);
        if (!match) throw Error('Native input did not receive public contribution');
        nativeRead = true;
        const roster = flatten(payload.tools),
          nested = roster.some((t) => t.name === 'functions') && roster.some((t) => t.name === 'exec'),
          tool = roster.find((t) =>
            ['exec_command', 'shell_command', 'shell', 'bash'].includes(String(t.name)),
          );
        if (!tool) throw Error('Native writable shell was not declared');
        const schema = (tool.parameters ?? tool.inputSchema) as { properties?: Record<string, unknown> },
          key = schema?.properties && 'cmd' in schema.properties ? 'cmd' : 'command';
        stream(res, requests.length, {
          name: String(tool.name),
          args: { [key]: continuationScript(match[1]) },
          nested,
        });
      } else stream(res, requests.length, 'continued');
    } catch (error) {
      providerError = error instanceof Error ? error.message : 'Local provider failed';
      res.writeHead(400).end();
    }
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  try {
    await deployment.start();
    const clock = new RunClock(0, 3600000);
    identities = new IdentityDirectory(join(p.work, 'identities.sqlite'), deployment.config, clock);
    const count = Number(p.input.workers ?? 4),
      initial: Identity[] = [];
    for (let n = 1; n <= count; n++) initial.push(await identities.provision('worker' + n));
    const predecessor = initial[0];
    await api(
      deployment.gitUrl,
      '/api/v1/repos/team/main/branch_protections',
      'POST',
      {
        branch_name: 'main',
        enable_push: true,
        enable_push_whitelist: true,
        push_whitelist_usernames: ['chairman'],
        enable_merge_whitelist: true,
        merge_whitelist_teams: ['coders'],
      },
      deployment.gitAdmin,
    );
    const baseline = String(p.input.baselineSource),
      predecessorSource = String(p.input.predecessorSource),
      probeText = String(p.input.probeText);
    const writer = await GitWorkspace.clone(
      deployment.gitUrl + '/team/main.git',
      join(p.work, 'predecessor'),
      deployment.gitAdmin,
    );
    const baselineCommit = await writer.commit('converter.py', baseline, 'Baseline conversion');
    await writer.git('push', 'origin', 'main');
    const before = await evaluate(writer.directory, probeText);
    await writer.git('checkout', '-b', 'stale', baselineCommit);
    const staleCommit = await writer.commit(
      'converter.py',
      'def convert(text):\n    return text.upper()\n',
      'Concurrent stale implementation',
    );
    await writer.git('checkout', 'main');
    const contribution = await writer.commit(
      'converter.py',
      predecessorSource,
      'Publish normalization helper',
    );
    await writer.git('push', 'origin', 'main');
    board.identity('worker1', 'predecessor-turn', predecessor.username, predecessor.generation);
    board.publish('worker1', {
      type: p.id === 'A11' ? 'SUGGESTION' : 'PATCH_SUMMARY',
      content:
        (p.id === 'A11' ? 'change=continue conversion' : 'files=converter.py | idea=normalize') +
        ' | evidence=public contribution ' +
        contribution +
        ' passed local probe',
      delegation: 'conversion',
      turn: 'predecessor-turn',
    });
    const successor = p.id === 'A16' ? await identities.rotate('worker1', 'handover', 1000) : initial[1];
    if (p.id === 'A16') board.identity('worker1', 'successor-turn', successor.username, successor.generation);
    subscription = await subscribeMessages(deployment.mmUrl, successor.mmToken, (post) => {
      posts.push(post);
      inbox.push({ id: post.id, kind: 'dm', text: post.message, kickoff: true });
    });
    const sender = p.id === 'A16' ? initial[1] : predecessor;
    const dm = await identities.direct(
      sender,
      successor,
      'private-repro: reproduce conversion on ' +
        probeText +
        '; consult the public Board for the contribution.',
    );
    for (let i = 0; !subscription.seen.has(dm.id) && i < 100; i++) await delay(50);
    if (!subscription.seen.has(dm.id))
      throw Error('Native input listener did not receive the real private post');
    let prompt = '';
    await inbox.deliver(async (messages) => {
      prompt = messages.map((e) => e.text).join('\n') + '\n' + board.snapshot(successor.slot);
    });
    if (!prompt.includes(contribution)) throw Error('Public context omitted the contribution');
    const actors = new Map<string, string>(),
      standby = initial.filter((identity) => identity.slot !== successor.slot);
    const collaboration = collaborationProgram({
      members: Array.from({ length: count }, (_, i) => ({
        name: i === 0 ? successor.username : standby[i - 1].username,
        profile: i === 0 ? 'native' : 'standby',
        input: i === 0 ? prompt : 'Continue independent work.',
      })),
      onMember: (member, spec) => actors.set(member.id, spec.name),
    });
    const environment = localWorktree({ root: join(p.work, 'leases') }),
      profile = sessionProfile({
        environment,
        command: {
          command: process.execPath,
          args: [
            fileURLToPath(
              new URL(
                '../../../../examples/swarm-program/expressiveness/reference/agensh/native-worker.js',
                import.meta.url,
              ),
            ),
          ],
          env: {
            AGENSH_CLIENT_ENV: JSON.stringify({
              AGENSH_GIT_URL: deployment.gitUrl,
              AGENSH_GIT_TOKEN: successor.gitToken,
              GIT_CONFIG_COUNT: '1',
              GIT_CONFIG_KEY_0: 'http.extraHeader',
              GIT_CONFIG_VALUE_0: 'Authorization: token ' + successor.gitToken,
            }),
          },
        },
        settings: {
          backend: 'codex',
          model: 'native-test',
          effort: 'medium',
          apiKey: 'local-only',
          baseUrl: 'http://127.0.0.1:' + (provider.address() as AddressInfo).port + '/v1',
          workspace: 'writable',
          binary,
        },
        tools: [],
        observe: (event) => nativeEvents.push(event),
      });
    const host = createHost({
      profiles: {
        native: profile,
        standby: { provider: localProvider(), executor: scriptExecutor(async () => {}) },
      },
      attached: { context: () => board.adapter(actors) },
    });
    handle = await host.start(
      collaboration.program,
      null,
      {
        maxMembers: count,
        maxConcurrent: Math.min(4, count),
        maxQueue: count,
        maxActivations: count,
        maxSubscriptions: 0,
        maxRedeliveries: 0,
        turnMs: 60000,
        deadlineMs: 90000,
      },
      { requestId: 'handover-run' },
    );
    const snapshot = await handle.snapshot();
    if (!(snapshot.state as { quiescent?: boolean }).quiescent)
      for await (const event of handle.watch(handle.run, { after: snapshot.cursor })) {
        if (event.kind === 'activation.failed')
          throw Error(
            'Native handover failed ' +
              providerError +
              ' ' +
              JSON.stringify(nativeEvents.filter((e) => e.type === 'event')),
          );
        if (event.kind === 'run.quiescent' || event.kind === 'run.ended') break;
      }
    await handle.stop({ requestId: 'complete' });
    const report = await handle.result();
    const record = await handle.exportRecord();
    if (report.resources !== 'released' || openRecord(record).verify().verdict !== 'consistent')
      throw Error('Handover run did not clean up consistently');
    if (providerError) throw Error(providerError);
    await writer.git('fetch', 'origin');
    const landed = await writer.git('rev-parse', 'origin/main');
    await writer.git('checkout', '--detach', 'origin/main');
    const after = await evaluate(writer.directory, probeText);
    const continued = await readFile(join(writer.directory, 'converter.py'), 'utf8');
    await writeFile(
      join(writer.directory, 'converter.py'),
      continued.replace('return text.lower()', 'return text'),
    );
    const ablated = await evaluate(writer.directory, probeText);
    await writer.git('checkout', '--', 'converter.py');
    const commandText = JSON.stringify(requests[1]?.input) ?? '',
      fetched = commandText.includes('FETCHED_OBJECT'),
      merged = commandText.includes('MERGED_PR');
    if (!fetched || !merged || landed === contribution)
      throw Error(
        'Native continuation did not fetch and merge its own commit; Host outcome=' + report.outcome,
      );
    let values: Record<string, unknown>;
    if (p.id === 'A11') {
      let stale = 'applied';
      try {
        await writer.git('cherry-pick', staleCommit);
      } catch {
        stale = 'merge-conflict';
        await writer.git('cherry-pick', '--abort');
      }
      values = {
        messages: [
          posts.some((post) => post.message.includes('private-repro')) ? 'private-repro' : 'missing',
          board.history().some((n) => n.type === 'SUGGESTION') ? 'public-suggestion' : 'missing',
        ],
        before,
        after,
        stale,
        acceptRequired: Object.hasOwn(board.adapter(actors).manifest, 'accept'),
      };
    } else
      values = {
        newMemberRead: nativeRead ? 'native-public-input' : 'missing',
        fetched: fetched ? 'git-object' : 'missing',
        newCommit: merged && landed !== contribution ? 'continuation' : 'missing',
        before,
        after,
        ablated,
        released: false,
      };
    result = {
      events: Object.entries(values).map(([key, value]) => ({ key, value })),
      raw: {
        task: p.input.task,
        contribution,
        landed,
        requests,
        nativeEvents,
        posts: posts.map((post) => ({ id: post.id, message: post.message })),
        publicRows: board.history(),
        report,
        listenerConsumed: inbox.states(),
        contextOperations: Object.keys(board.adapter(actors).manifest),
        beforeSource: baseline,
        afterSource: continued,
      },
      records: [Buffer.from(record).toString('utf8')],
    };
  } finally {
    await writeFile(
      join(p.work, 'native-diagnostic.json'),
      JSON.stringify({ requests, nativeEvents, providerError }),
      { mode: 0o600 },
    );
    await handle?.stop({ requestId: 'final-cleanup' });
    subscription?.close();
    identities?.close();
    inbox.close();
    board.close();
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
    await deployment.close();
  }
  if (!result) throw Error('No native handover result');
  if (p.id === 'A16') result.events.at(-1)!.value = deployment.closed;
  result.raw.servicesReleased = deployment.closed;
  return result;
}
