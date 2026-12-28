import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import type { RunEvidence } from '../../expressiveness/driver.js';
import type { WorkspaceProof } from '../../expressiveness/provision.js';
import { audit } from '../../expressiveness/checks/audit.js';
import { verifyTransport } from '../../expressiveness/checks/transport.js';
import { verifyObjects } from '../../expressiveness/checks/objects.js';
import { evaluateGit } from '../../expressiveness/checks/git.js';
import { runSample } from '../../expressiveness/runner.js';
import { verifyRules } from '../../expressiveness/verify.js';
import type { Packet, Sample } from '../model.js';
import { controlledResponses, prompts, replies, type ModelInput } from './loopback.js';

const execute = promisify(execFile);
const model = 'gpt-6.1-sol';
const value = (data: Record<string, unknown>) => Object.entries(data).map(([key, value]) => ({ key, value }));
const blocked = (reason: string): Sample => ({ events: [], blocked: reason, raw: { unavailable: reason } });

function resources(run: RunEvidence, workspace: WorkspaceProof) {
  const count = (status: string) => run.resources.filter((e) => e.status === status).length;
  const allocated = workspace.remote.filter((r) => r.kind === 'allocated');
  const absent = allocated.filter(
    (r) =>
      workspace.absent.includes(r.resourceId) &&
      workspace.remote.some(
        (e) => e.kind === 'released' && e.resourceId === r.resourceId && e.identity === r.identity,
      ),
  ).length;
  return { allocated: count('allocated'), stopped: count('stopped'), released: count('released'), absent };
}

async function pair({ vector, work }: Packet, archive: string): Promise<Sample> {
  if (vector === 'P4' && !process.env.FIDELITY_CODEX) return blocked('P4 requires a native Codex executable');
  if (vector === 'P5' && !process.env.FIDELITY_SANDBOX_CONFIG)
    return blocked('P5 requires an OpenSandbox deployment');
  const entry = resolve('test/cutover/expressiveness/native-roundtrip.js');
  const result = await execute(process.execPath, [entry, vector], {
    cwd: work,
    env: {
      ...process.env,
      ANYSWARM_PROBE_MODEL: model,
      ANYSWARM_TEST_IMAGE: process.env.FIDELITY_WORKER_IMAGE,
      ANYSWARM_NATIVE_CODEX: process.env.FIDELITY_CODEX,
      ANYSWARM_SANDBOX_CONFIG: process.env.FIDELITY_SANDBOX_CONFIG,
    },
    timeout: 240_000,
  });
  const summary = JSON.parse(result.stdout);
  const entries = await readdir(join(work, 'experiments'));
  if (entries.length !== 1) throw Error('Ambiguous roundtrip root');
  const read = async (name: string) =>
    JSON.parse(await readFile(join(work, 'experiments', entries[0], vector, name + '.json'), 'utf8'));
  const run: RunEvidence = await read('run'),
    workspace: WorkspaceProof = await read('workspace');
  if (vector !== 'P4' && workspace.candidateDigest !== archive) throw Error('Foreign Worker image');
  const receipts = await read('receipts');
  const evidence = audit(run, receipts);
  const client = { backend: run.backend, environment: summary.environment, traffic: 'controlled' };
  const threads = evidence.events.flatMap((e) => (e.type === 'session' ? [e.sessionId] : []));
  const execution = {
    threads: new Set(threads).size,
    turns: threads.length,
    requests: receipts.length,
    toolCalls: evidence.calls.length,
    files: run.files.length,
  };
  return {
    events: value({ client, execution, release: resources(run, workspace) }),
    records: [run.record],
    raw: { run, workspace, receipts, provider: await read('requests'), summary },
  };
}

function lostReply(request: ModelInput) {
  const [fragment, ...next] = prompts(request);
  const history = replies(request);
  const committed = history.find((e) => (e.value as { text?: string })?.text === fragment)?.value as
    | { operationId: string }
    | undefined;
  if (!next.length) return committed ? committed.operationId : { name: 'board_write', args: { text: fragment } };
  if (!committed) throw Error('No committed original receipt in resumed native session');
  const follow = 'seen:' + committed.operationId;
  if (history.some((e) => (e.value as { text?: string })?.text === follow)) return 'verified receipt';
  if (!history.some((e) => Array.isArray(e.value) && e.value.some((v) => v.text === fragment)))
    return { name: 'board_read' };
  return { name: 'board_write', args: { text: follow } };
}

type Client = { seat: number; step: number; head?: string };
const shell = (cmd: string) => ({ name: 'exec_command', args: { cmd, yield_time_ms: 10000 } });
const context = (op: string, args: object = {}) => ({ name: 'context_' + op, args });

/** The stopped holder and its actual late packet are supplied by #412. Only
 * release the survivor's next action once recovery appears in real Git. */
async function recovery(work: string, c: Client) {
  if (c.step++ === 0) {
    if (!c.seat) return shell('python3 job.py claim recover && sleep 90');
    for (let n = 0; n < 500; n++) {
      const msg = await execute('git', ['--git-dir', join(work, 'git/team.git'), 'log', '-1', '--pretty=%s']);
      if (msg.stdout.trim() === 'Recover abandoned task')
        return shell('git pull -q --rebase && python3 job.py claim recover');
      await delay(50);
    }
    throw Error('Recovery did not reach Git');
  }
  if (c.seat === 1 && c.step === 2)
    return shell('echo 173 >solution/answer.txt && python3 job.py publish recover');
  return 'done';
}

/** Same private session makes each request. The gate orders external choices,
 * never retires a member or creates the successor itself. */
function delayed() {
  const gates = new Map<string, ReturnType<typeof Promise.withResolvers<string>>>();
  function gate(key: string) {
    if (!gates.has(key)) gates.set(key, Promise.withResolvers<string>());
    return gates.get(key)!;
  }
  async function wait(key: string) {
    let timer;
    try {
      return await Promise.race([
        gate(key).promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('Unmet handoff barrier ' + key)), 45_000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  return async (c: Client, request: ModelInput) => {
    const step = c.step++,
      last = replies(request).at(-1);
    const head = () => {
      const commit = last?.text.match(/Accepted workspace ([a-f0-9]{40})/)?.[1];
      if (!commit) throw Error('Worker has no publication receipt');
      return commit;
    };
    if (c.seat === 2) {
      if (step === 0) return context('inbox');
      if (step === 1) return context('inspect');
      if (step === 2) return context('claim', { task: 'successor' });
      if (step === 3) {
        await wait('peer');
        return shell('git pull -q --rebase && echo 42 >solution/answer.txt && python3 job.py post workspace');
      }
      if (step === 4) return context('publish', { commit: head(), summary: 'Delivered the successor result' });
      gate('successor').resolve('ok');
      return 'done';
    }
    if (step === 0) {
      if (c.seat) await wait('first');
      return context('claim', { task: 'step' });
    }
    if (step === 1) {
      gate(c.seat ? 'second' : 'first').resolve((last?.value as { author: string }).author);
      await wait('second');
      return context('inspect');
    }
    if (!c.seat) {
      if (step === 2) return context('send', { to: await wait('second'), body: 'Please switch to tokenize' });
      if (step === 3) {
        gate('sent').resolve('ok');
        await wait('suggestion');
        return context('inspect');
      }
      if (step === 4) return context('accept', { id: 'lower' });
      if (step === 5) return shell('echo 41 >solution/first.txt && python3 job.py post workspace');
      if (step === 6) {
        c.head = head();
        return context('publish', { commit: c.head, summary: 'A public checkpoint for normalizer' });
      }
      if (step === 7) return shell('python3 job.py delay workspace');
      if (step === 8) return context('claim', { task: 'late-write' });
      if (step === 9) {
        gate('checkpoint').resolve('ok');
        return context('retire', { checkpoint: c.head, reason: 'Ready for successor' });
      }
      return 'volunteered';
    }
    if (step === 2) {
      await wait('sent');
      return context('inbox');
    }
    if (step === 3) return context('claim', { task: 'tokenize' });
    if (step === 4) return context('suggest', { id: 'lower', body: 'Lowercase', task: 'normalize' });
    if (step === 5) {
      gate('suggestion').resolve('ok');
      await wait('checkpoint');
      return shell('echo present >solution/peer.txt && python3 job.py post workspace');
    }
    if (step === 6) return shell('git rebase origin/main && ls solution && python3 job.py retry workspace');
    if (step === 7) return context('publish', { commit: head(), summary: 'integrated tokenize' });
    gate('peer').resolve('ok');
    await wait('successor');
    return 'delivered';
  };
}

async function fault(id: 'FG' | 'FL' | 'FA', work: string, image: string, archive: string): Promise<Sample> {
  const next = delayed(),
    clients = new Map<string, Client>();
  const provider = await controlledResponses((request) => {
    if (id === 'FL') return lostReply(request);
    const key = (request as { prompt_cache_key?: string }).prompt_cache_key;
    if (!key) throw Error('Unexpected native session identifier');
    if (!clients.has(key)) clients.set(key, { seat: clients.size, step: 0 });
    const client = clients.get(key)!;
    return id === 'FG' ? recovery(work, client) : next(client, request);
  }, 60);
  try {
    const result = await runSample(
      id,
      {
        provider: 'loopback',
        traffic: 'controlled',
        headers: {},
        image,
        model,
        effort: 'medium',
        upstream: provider.baseUrl + '/responses',
      },
      work,
      archive,
    );
    const { run, workspace } = result;
    const raw = { result, provider: provider.trace };
    const records = [run.record];
    const client = { backend: run.backend, environment: result.plan.environment, traffic: 'controlled' };
    try {
      const evidence = audit(run, result.requests);
      const transport = verifyTransport(result, evidence);
      const release = resources(run, workspace);
      if (id !== 'FL') await verifyObjects(result, work, work);
      const rules = await verifyRules(result, evidence, work);
      if (id === 'FL') {
        const writes = evidence.calls.filter((c) => c.name === 'board_write' && c.effect === 'committed');
        const unknown = new Set(
          provider.trace.requests.flatMap((r) =>
            replies(r)
              .filter((reply) => (reply.value as { code?: string })?.code === 'UNKNOWN')
              .map((reply) => reply.id),
          ),
        );
        const intervention = {
          seenUnknown: unknown.size,
          sameReceiptAttempts: writes.filter((c) => c.operationId === run.dropped).length,
        };
        const progress = {
          effects: new Set(writes.map((c) => c.operationId)).size,
          receipts: new Set(run.receipts.map((r) => (r as { operationId?: string }).operationId)).size,
        };
        return { events: value({ client, intervention, progress, release }), records, raw: { ...raw, transport } };
      }
      const proof = result.git!;
      const intervention =
        id === 'FG'
          ? {
              recovered: proof.events.filter((e) => e.kind === 'recover' && e.accepted).length,
              git: proof.late?.http ?? null,
            }
          : { port: proof.late?.port ?? null, git: proof.late?.http ?? null };
      const paths = await execute('git', [
        '--git-dir',
        join(work, 'git/team.git'),
        'ls-tree',
        '--name-only',
        '-r',
        'main',
        'current_tasks/',
      ]);
      const progress = {
        locks: paths.stdout.split('\n').filter(Boolean).length,
        ...(await evaluateGit(id, join(work, 'tree'), image)),
      };
      return {
        events: value({ client, intervention, progress, release }),
        records,
        raw: { ...raw, transport, rules },
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Unexplained platform failure';
      return {
        events: [],
        records,
        raw,
        ...(reason.startsWith('NOT_OBSERVED') || provider.trace.errors.length
          ? { inconclusive: reason }
          : { failed: reason }),
      };
    }
  } finally {
    await provider.close();
  }
}

export async function platform(packet: Packet): Promise<Sample> {
  const image = process.env.FIDELITY_WORKER_IMAGE;
  const archive = createHash('sha256')
    .update(await readFile('sdk.tgz'))
    .digest('hex');
  if (packet.vector !== 'P4') {
    if (!image) return blocked('Build FIDELITY_WORKER_IMAGE using this archive');
    const deployed = await execute('docker', [
      'image',
      'inspect',
      image,
      '--format',
      '{{index .Config.Labels "org.anyswarm.archive.sha256"}}',
    ]).catch(() => undefined);
    if (!deployed) return blocked('Docker image not available');
    if (deployed.stdout.trim() !== archive) return blocked('Docker image revision differs from this archive');
  }
  if (/^P[0-5]$/.test(packet.vector)) return pair(packet, archive);
  if (!['FG', 'FA', 'FL'].includes(packet.vector) || !image) throw Error('Unknown deployment');
  return fault(packet.vector as 'FG' | 'FA' | 'FL', packet.work, image, archive);
}
