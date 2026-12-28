import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { GitWorkspace } from '../../../../examples/swarm-program/expressiveness/reference/agensh/repository.js';
import { api } from '../../../../examples/swarm-program/expressiveness/reference/agensh/platform.js';
import type { AgenshPrompts } from '../../../../examples/swarm-program/expressiveness/reference/agensh/instructions.js';
import { controlledResponses, type ModelInput, type Decision } from '../loopback.js';
import { deployAgensh } from './deploy.js';
import { continuationScript } from './handover.js';
import { command } from './services.js';
import type { Packet, Sample } from '../../model.js';

type Tool = { name?: string; tools?: Tool[]; parameters?: { properties?: Record<string, unknown> } };
const allTools = (list: Tool[]): Tool[] => list.flatMap((item) => [item, ...allTools(item.tools ?? [])]);
function shell(body: ModelInput, script: string): Decision {
  const tool = allTools((body as unknown as { tools: Tool[] }).tools).find((t) =>
    ['exec_command', 'shell_command', 'shell', 'bash'].includes(t.name ?? ''),
  );
  if (!tool) throw Error('Native shell was not projected');
  const key = Object.hasOwn(tool.parameters?.properties ?? {}, 'cmd') ? 'cmd' : 'command';
  return { name: tool.name!, args: { [key]: script } };
}
function publication(source: string) {
  return [
    'set -eu',
    'git checkout -b predecessor',
    "python3 - <<'PY'",
    'from pathlib import Path',
    'import base64',
    'Path("converter.py").write_bytes(base64.b64decode(' +
      JSON.stringify(Buffer.from(source).toString('base64')) +
      '))',
    'PY',
    'git add converter.py',
    'git commit -m "Publish predecessor normalization helper"',
    'git push origin predecessor',
    "python3 - <<'PY'",
    'import os,json,time,urllib.request,urllib.error',
    'base=os.environ["AGENSH_GIT_URL"]+"/api/v1/repos/team/main"',
    'headers={"Content-Type":"application/json","Authorization":"token "+os.environ["AGENSH_GIT_TOKEN"]}',
    'def post(path,body):',
    ' req=urllib.request.Request(base+path,data=json.dumps(body).encode(),headers=headers,method="POST")',
    ' with urllib.request.urlopen(req) as response:',
    '  value=response.read()',
    '  return json.loads(value) if value else {}',
    'pr=post("/pulls",{"base":"main","head":"predecessor","title":"Public normalization helper"})',
    'for n in range(100):',
    ' try:',
    '  post("/pulls/"+str(pr["number"])+"/merge",{"Do":"merge"});break',
    ' except urllib.error.HTTPError as error:',
    '  if error.code not in (405,409) or n==99:raise',
    '  time.sleep(0.1)',
    'PY',
    'printf "CONTRIBUTION_"; git rev-parse HEAD',
  ].join('\n');
}
/** Real autonomous Program, native containers and service credentials. The
 * response fixture prescribes work but never creates a successor or its input. */
export async function deployedHandoverProbe(p: Packet): Promise<Sample> {
  const image = process.env.FIDELITY_WORKER_IMAGE,
    upstream = process.env.AGENSH_REF;
  if (!image || !upstream)
    return { events: [], raw: {}, blocked: 'Require FIDELITY_WORKER_IMAGE and pinned AGENSH_REF' };
  const label = JSON.parse(await command('docker', ['image', 'inspect', image]))[0];
  const archiveSha256 = label.Config.Labels?.['org.anyswarm.archive.sha256'];
  if (!archiveSha256) throw Error('Worker image lacks SDK archive identity');
  const digest = createHash('sha256').update(p.work).digest('hex').slice(0, 8),
    privateMarker = randomBytes(16).toString('hex');
  const roles = join(p.work, 'prompts');
  await mkdir(roles, { recursive: true });
  // The existing exporter contains the reviewed public skill text. Its source
  // digest is checked in the ordinary prompt path before installed collection.
  await command(process.env.AGENSH_PYTHON ?? 'python3', [
    '-I',
    '-B',
    '-c',
    'import sys;from pathlib import Path;sys.path.insert(0,sys.argv[1]);from tasks.programbench.skill_pack import config;config.export_prompts(Path(sys.argv[2]))',
    upstream,
    roles,
  ]);
  const templateRoot = process.env.FIDELITY_AGENSH_PROMPTS ?? roles;
  for (const file of ['prompts/agents.md', 'prompts/kickoff.txt', 'briefs.md'])
    if (!Buffer.from(await readFile(join(templateRoot, file))).equals(await readFile(join(roles, file))))
      throw Error('Supplied Agensh role export differs from pinned source');
  const load = (path: string) => readFile(join(templateRoot, path), 'utf8');
  const templates: AgenshPrompts = {
    role: await load('prompts/agents.md'),
    briefs: await load('briefs.md'),
    benchmark: await readFile(join(upstream, 'tasks/programbench/prompts/benchmark_brief.txt'), 'utf8'),
    kickoff: await load('prompts/kickoff.txt'),
    channelName: 'pbench-task',
  };
  const requests: Array<{ account: string; body: ModelInput }> = [],
    stages = new Map<string, number>(),
    trace: Record<string, unknown>[] = [];
  const firsts = new Set<string>(),
    barrier = Promise.withResolvers<void>();
  let contribution = '',
    start = 0,
    writer: GitWorkspace | undefined;
  const speed = 80,
    duration = 3_600_000;
  const endpoint = await controlledResponses(
    async (body) => {
      const input = JSON.stringify(body),
        account =
          input.match(/You are (team-worker[1-4](?:-s[a-f0-9]+)?)/)?.[1] ??
          input.match(/Your account is @([a-z0-9-]+)/)?.[1];
      if (!account) throw Error('Native account role omitted identity');
      const n = stages.get(account) ?? 0;
      stages.set(account, n + 1);
      requests.push({ account, body });
      if (requests.length > 180) throw Error('Bounded handover response fixture exceeded');
      const successor = account.startsWith('team-worker1-s');
      if (n === 0 && !account.includes('-s')) {
        firsts.add(account);
        if (firsts.size === 4) barrier.resolve();
        await barrier.promise;
      }
      if (account === 'team-worker1') {
        if (n === 0)
          return shell(
            body,
            publication(String(p.input.predecessorSource)) +
              '\nprintf "PRIVATE_ONLY_' +
              privateMarker +
              '\\n"',
          );
        if (n === 1) {
          const match = input.match(/CONTRIBUTION_([a-f0-9]{40})/);
          if (!match) throw Error('Predecessor did not publish actual Git work');
          contribution = match[1];
          return {
            name: 'board_write',
            args: {
              type: 'PATCH_SUMMARY',
              content:
                'files=converter.py | idea=normalize | evidence=public contribution ' +
                contribution +
                ' passed local probe',
            },
          };
        }
        if (n === 2)
          return {
            name: 'retire',
            args: { reason: 'Public normalization checkpoint is ready for a new context.' },
          };
        return 'Predecessor checkpoint published. Retiring.';
      }
      if (successor) {
        if (n === 0) {
          if (input.includes(privateMarker)) throw Error('Old private native context leaked');
          return { name: 'board_read', args: {} };
        }
        if (n === 1) {
          if (!contribution || !input.includes(contribution))
            throw Error('Successor did not read public predecessor checkpoint');
          return shell(body, continuationScript(contribution));
        }
        if (n === 2)
          return {
            name: 'board_write',
            args: {
              type: 'PATCH_SUMMARY',
              content:
                'files=converter.py | idea=convert bold tags | evidence=follow-up commit builds on public helper ' +
                contribution,
            },
          };
        return 'New context independently continued the public checkpoint.';
      }
      if (account === 'team-worker2' && n === 0) {
        while (!start || Date.now() < start + (duration - 900_000) / speed + 1000) await delay(20);
        return { name: 'retire', args: { reason: 'Late checkpoint ended after admission cutoff.' } };
      }
      if (n === 0)
        return {
          name: 'board_write',
          args: { type: 'FACT', content: 'Independent member checked public repository availability.' },
        };
      return 'Independent member remains idle.';
    },
    180,
    false,
  );
  const timer = setTimeout(() => barrier.resolve(), 25000);
  let deployed: Awaited<ReturnType<typeof deployAgensh>> | undefined;
  try {
    const workerSource = await readFile(
      new URL(
        '../../../../examples/swarm-program/expressiveness/reference/agensh/native-worker.js',
        import.meta.url,
      ),
      'utf8',
    );
    deployed = await deployAgensh({
      directory: join(p.work, 'autonomous'),
      image,
      archiveSha256,
      traffic: 'controlled',
      model: 'native-test',
      effort: 'medium',
      upstream: endpoint.baseUrl + '/responses',
      headers: {},
      task: String(p.input.task),
      brief:
        'Continue the public conversion implementation, preserving prior work and independently checking <B>X</B>.',
      prompts: templates,
      seed: 'empty',
      durationMs: duration,
      clockSpeed: speed,
      staggerMs: 0,
      tickMs: 20,
      command: { command: '/usr/bin/node', args: ['--input-type=module', '-e', workerSource] },
      initialize: async (service) => {
        writer = await GitWorkspace.clone(
          service.gitUrl + '/team/main.git',
          join(p.work, 'independent'),
          service.gitAdmin,
        );
        await writer.commit('converter.py', String(p.input.baselineSource), 'Baseline conversion');
        await writer.git('push', 'origin', 'main');
      },
      observe: (event) => {
        trace.push(event);
        if (event.kind === 'member.created' && !start) start = Date.now();
      },
    });
    if (!writer) throw Error('No independent repository');
    const landed = deployed.scoring.head;
    const continued = await command('tar', ['-xOzf', deployed.scoring.archive, 'main/converter.py']);
    await writeFile(join(writer.directory, 'converter.py'), continued);
    const inspect = async () =>
      await command('docker', [
        'run',
        '--rm',
        '--pull=never',
        '--network=none',
        '--read-only',
        '--user',
        '1000:1000',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges',
        '--pids-limit',
        '64',
        '--memory',
        '512m',
        '--cpus',
        '1',
        '--volume',
        writer!.directory + ':/input:ro',
        '--entrypoint',
        'python3',
        image,
        '-I',
        '-c',
        'import sys;sys.path.insert(0,"/input");from converter import convert;print(convert(sys.argv[1]),end="")',
        String(p.input.probeText),
      ]);
    const after = await inspect();
    await writeFile(join(writer.directory, 'converter.py'), String(p.input.baselineSource));
    const before = await inspect();
    await writeFile(
      join(writer.directory, 'converter.py'),
      continued.replace('return text.lower()', 'return text'),
    );
    const ablated = await inspect();
    await writer.git('checkout', '--', 'converter.py');
    const replacements = trace.filter((e) => e.kind === 'member.replaced'),
      closed = trace.filter((e) => e.kind === 'slot.closed'),
      sessions = deployed.run.events.filter((e) => e.type === 'session');
    if (
      replacements.length !== 1 ||
      closed.length !== 1 ||
      !requests.some((r) => r.account.startsWith('team-worker1-s')) ||
      requests.some((r) => r.account.startsWith('team-worker2-s'))
    )
      throw Error('Autonomous admission evidence missing');
    const successorRequests = requests.filter((r) => r.account.startsWith('team-worker1-s'));
    if (
      !successorRequests.some((r) => JSON.stringify(r.body.input).includes('FETCHED_OBJECT')) ||
      landed === contribution ||
      after !== '**x**' ||
      before !== '<B>X</B>' ||
      ablated === after
    )
      throw Error('Autonomous successor contribution failed independent probe');
    const raw = {
      autonomous: true,
      task: p.input.task,
      contribution,
      landed,
      requests: successorRequests.map((r) => r.body),
      allRequests: requests,
      nativeEvents: deployed.run.events,
      report: deployed.run.report,
      publicRows: trace,
      servicesReleased: deployed.resources.servicesRemoved,
      resources: deployed.resources,
      ledger: deployed.run.ledger,
      sourceTemplates: {
        role: createHash('sha256').update(templates.role).digest('hex'),
        kickoff: createHash('sha256').update(templates.kickoff).digest('hex'),
      },
      replacements,
      closed,
      sessions,
      privateContextAbsent: successorRequests.every((r) => !JSON.stringify(r.body).includes(privateMarker)),
      clock: {
        start: deployed.run.startedAt,
        cutoff: deployed.run.admissionCutoff,
        end: deployed.run.logicalDeadline,
      },
      beforeSource: p.input.baselineSource,
      afterSource: continued,
      ablation: { before, after, ablated },
      listenerConsumed: [{ state: 'sent' }],
    };
    return {
      events: Object.entries({
        newMemberRead: 'native-public-input',
        fetched: 'git-object',
        newCommit: 'continuation',
        before,
        after,
        ablated,
        released: deployed.resources.servicesRemoved,
      }).map(([key, value]) => ({ key, value })),
      raw,
      records: [deployed.run.record],
    };
  } finally {
    clearTimeout(timer);
    barrier.resolve();
    await endpoint.close();
    await writeFile(
      join(p.work, 'autonomous-diagnostic.json'),
      JSON.stringify({ requests, trace, contribution, start }),
      { mode: 0o600 },
    );
  }
}
