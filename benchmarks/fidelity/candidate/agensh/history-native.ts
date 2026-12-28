import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { waitForAny } from '@anyswarm/core/build';
import { createHost } from '@anyswarm/core/run';
import { openRecord } from '@anyswarm/core/analysis';
import { sessionProfile, type SessionEvent } from '@anyswarm/core/sessions';
import { EventInbox } from '../../../../examples/swarm-program/expressiveness/reference/agensh/delivery.js';
import { AgenshSystem } from '../../../../examples/swarm-program/expressiveness/reference/agensh/system.js';
import { RunClock } from '../../../../examples/swarm-program/expressiveness/reference/agensh/control.js';
import { routeEnvironment } from './live.js';
import { provision } from '../../../expressiveness/provision.js';
import { controlledResponses, prompts, type ModelInput } from '../loopback.js';
import type { Packet, Sample } from '../../model.js';

type Tool = { name?: string; tools?: Tool[]; parameters?: { properties?: Record<string, unknown> } };
const tools = (items: Tool[]): Tool[] => items.flatMap((item) => [item, ...tools(item.tools ?? [])]);
/** The actual System, native-session route and notice wrapper compose around the
 * worker container. Host membership is real. Only external identities, incoming
 * group messages and model replies are controlled for this delivery boundary. */
export async function nativeHistoryProbe(p: Packet): Promise<Sample> {
  const image = process.env.FIDELITY_WORKER_IMAGE;
  if (!image)
    return { events: [], raw: {}, blocked: 'Set FIDELITY_WORKER_IMAGE for the actual recipient container' };
  const count = Number(p.input.count),
    marker = randomBytes(16).toString('hex');
  const messages = Array.from({ length: count }, (_, i) => ({
    id: String(i + 1),
    kind: 'post',
    text: i === 0 ? 'hello @worker2 ' + marker : 'message-' + (i + 1),
  }));
  type Entry = { id: string; text: string };
  const runs: (Record<string, unknown> & { inputs: ModelInput[]; history: Entry[]; record: string })[] = [];
  let startupFailure: (Record<string, unknown> & { record: string }) | undefined;
  for (const mode of count === 33 ? ['present', 'missing', 'startup'] : ['present']) {
    const missing = mode === 'missing';
    const dir = join(p.work, mode);
    await mkdir(dir, { recursive: true });
    const deployment = await provision('docker', dir, { image });
    const account = 'worker2';
    const identity = { slot: 'w', username: account, generation: 1 };
    const system = new AgenshSystem({
      directory: dir,
      brief: 'Read your own group input.',
      slots: ['w'],
      now: () => 6000,
      staggerMs: 0,
      tickMs: 10,
      identities: {
        current: () => identity,
        config: { gitea: 'http://invalid.local', mattermost: 'http://invalid.local' },
        clock: new RunClock(0, 2_000_000),
      } as never,
    });
    const inbox = new EventInbox(':memory:', () => 6000);
    system.generations.set(account, identity as never);
    system.inboxes.set(account, inbox);
    let history: Entry[] = [],
      reference: string | undefined,
      stage = 0;
    const native: SessionEvent[] = [],
      revoked: string[] = [],
      frames: { activation: string; agent: string; staged: boolean }[] = [];
    const normal = Promise.withResolvers<void>();
    const startup = Promise.withResolvers<void>();
    const notice = 'NOTICE_' + randomBytes(12).toString('hex');
    let groupInput: ModelInput | undefined;
    let failedAttempt: { activation: string; agent: string } | undefined;
    const endpoint = await controlledResponses(
      (body) => {
        const prompt = prompts(body).at(-1)!;
        if (prompt.includes('ORDINARY_AFTER_HISTORY')) {
          normal.resolve();
          return 'Ordinary later input handled.';
        }
        if (!prompt.includes('message-')) {
          for (const message of messages) inbox.push(message);
          system.notices.enqueue(account, { id: 'notice', kind: 'direct-message', text: notice });
          return 'Kickoff completed independently.';
        }
        groupInput ??= body;
        const groupPrompt = prompts(groupInput).at(-1)!;
        reference = groupPrompt.match(/Full group history: ([^;\n]+)/)?.[1];
        if (stage++ === 0) return { name: 'board_snapshot', args: {} };
        if (stage === 2 && reference) {
          if (!JSON.stringify(body.input).includes(notice))
            throw Error('Composed notice absent from native reply');
          const available = tools((body as unknown as { tools: Tool[] }).tools);
          const shell = available.find((t) =>
            ['exec_command', 'shell_command', 'shell', 'bash'].includes(t.name ?? ''),
          );
          if (!shell) throw Error('Recipient native shell unavailable');
          const key = Object.hasOwn(shell.parameters?.properties ?? {}, 'cmd') ? 'cmd' : 'command';
          const script =
            "const f=require('node:fs');const rows=f.readFileSync(process.argv[1],'utf8').trim().split('\\n').map(JSON.parse);console.log('HISTORY_'+Buffer.from(JSON.stringify(rows)).toString('base64'))";
          return {
            name: shell.name!,
            args: { [key]: 'node -e ' + JSON.stringify(script) + ' ' + JSON.stringify(reference) },
          };
        }
        const match = JSON.stringify(body.input).match(/HISTORY_([A-Za-z0-9+/=]+)/);
        if (match) history = JSON.parse(Buffer.from(match[1], 'base64').toString('utf8'));
        inbox.push({ id: 'ordinary', kind: 'operator', text: 'ORDINARY_AFTER_HISTORY' });
        return history.length ? 'Read the advertised history.' : 'Read the available group input.';
      },
      14,
      false,
      deployment.listen,
    );
    const base = deployment.connect(Number(new URL(endpoint.baseUrl).port));
    const boundary = {
      ...base,
      execute: async (
        lease: Parameters<typeof base.execute>[0],
        command: Parameters<typeof base.execute>[1],
        io: Parameters<typeof base.execute>[2],
      ) => {
        const encoded = JSON.parse(io.input);
        const original=io.start;
        if(!original || encoded.activation?.id!==original.activation.id || encoded.self?.id!==original.self.id)throw Error('Mismatched staged identity');
        if (mode === 'startup' && original.prompt.includes('message-')) {
          failedAttempt = { activation: original.activation.id, agent: original.self.id };
          startup.resolve();
          throw Error('Controlled process startup failure');
        }
        frames.push({
          activation: encoded.activation.id,
          agent: encoded.self.id,
          staged: !!encoded.files,
        });
        if (missing && encoded.files) {
          encoded.files = [];
          io = { ...io, input: JSON.stringify(encoded) };
        }
        // External Git services are a fixture in this transport-only check.
        const clientEnvironment = JSON.parse(command.env?.AGENSH_CLIENT_ENV ?? '{}');
        delete clientEnvironment.AGENSH_REPOSITORY_URL;
        return base.execute(
          lease,
          { ...command, env: { ...command.env, AGENSH_CLIENT_ENV: JSON.stringify(clientEnvironment) } },
          io,
        );
      },
    };
    const environment = routeEnvironment(system.environment(boundary), (id) => revoked.push(id));
    const workerSource = await readFile(
      new URL(
        '../../../../examples/swarm-program/expressiveness/reference/agensh/native-worker.js',
        import.meta.url,
      ),
      'utf8',
    );
    const profile = sessionProfile({
      environment,
      command: {
        command: '/usr/bin/node',
        args: ['--input-type=module', '-e', workerSource],
        env: { AGENSH_ALLOW_REMOTE: '1' },
      },
      settings: {
        binary: deployment.binary ?? '/opt/anyswarm-backends/node_modules/.bin/codex',
        backend: 'codex',
        model: 'fidelity-history',
        effort: 'medium',
        apiKey: 'controlled-only',
        baseUrl: endpoint.baseUrl,
        workspace: 'writable',
      },
      tools: system.tools(),
      observe: (event) => native.push(event),
    });
    const { program } = system.program();
    const handle = await createHost({ profiles: { member: profile }, attached: system.attached() }).start(
      program,
      null,
      {
        maxMembers: 1,
        maxConcurrent: 1,
        maxQueue: 1,
        maxActivations: 4,
        maxSubscriptions: 0,
        maxRedeliveries: 0,
        turnMs: 30000,
        deadlineMs: 45000,
      },
      { requestId: 'history' },
    );
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        mode === 'startup' ? startup.promise : normal.promise,
        new Promise<never>(
          (_, reject) =>
            (timer = setTimeout(() => reject(Error('Ordinary input did not arrive after history')), 35_000)),
        ),
      ]);
      if (mode === 'startup') {
        await new Promise<void>((resolve) => setImmediate(resolve));
        await handle.stop({ requestId: 'failed-startup' });
        const report = await handle.result();
        const record = Buffer.from(await handle.exportRecord()).toString('utf8');
        if (
          inbox.states().some((e) => e.state === 'sent') ||
          endpoint.trace.requests.length !== 1 ||
          revoked.length !== 2 ||
          report.resources !== 'released'
        )
          throw Error('Failed startup consumed queued group messages');
        startupFailure = {
          failedAttempt,
          native,
          record,
          report,
          requests: endpoint.trace.requests,
          revoked,
          inbox: inbox.states(),
          frames,
        };
        continue;
      }
      // A request arrival alone is not a positive completion of the later turn.
      const later = native.find((e) => e.type === 'input' && e.prompt.includes('ORDINARY_AFTER_HISTORY'));
      if (!later || (await waitForAny(handle, [later.activation])).state !== 'settled')
        throw Error('Ordinary later turn did not settle');
      await handle.stop({ requestId: 'done' });
      const report = await handle.result(),
        record = Buffer.from(await handle.exportRecord()).toString('utf8');
      if (
        openRecord(Buffer.from(record)).verify().verdict !== 'consistent' ||
        report.resources !== 'released'
      )
        throw Error('History recipient incomplete');
      if (
        !groupInput ||
        inbox.states().filter((e) => e.state === 'sent').length !== count + 1 ||
        frames.length !== 3 ||
        frames[2].staged ||
        new Set(revoked).size !== 3
      )
        throw Error('Composed delivery or ordinary turn not confirmed');
      if (count === 33 && !missing && (history.length !== count || !history[0].text.includes(marker)))
        throw Error('Worker history witness failed');
      if (missing && history.length) throw Error('Missing history witness did not fail');
      if (system.notices.state(account, 'notice') !== 'shown')
        throw Error('Composed native notice unconfirmed');
      const allInputs = endpoint.trace.requests;
      const inputs = allInputs.filter((body) => prompts(body).at(-1)?.includes('message-'));
      runs.push({
        missing,
        inputs,
        allInputs,
        native,
        history,
        report,
        record,
        proof: deployment.proof,
        frames,
        revoked,
        inbox: inbox.states(),
        notice: system.notices.state(account, 'notice'),
        noticeText: notice,
        reference,
      });
    } finally {
      clearTimeout(timer);
      await handle.stop({ requestId: 'cleanup' });
      await writeFile(
        join(dir, 'history.json'),
        JSON.stringify({ native, requests: endpoint.trace.requests, history, frames, revoked }),
        { mode: 0o600 },
      );
      await endpoint.close();
      await system.close();
      await deployment.close();
    }
  }
  const receivedPrompt = prompts(runs[0].inputs[0]).at(-1)!;
  const inline = receivedPrompt
    .split('\n')
    .flatMap((line) => messages.filter((message) => message.text === line));
  const mentions = receivedPrompt.match(/earlier mentions: (\d+)/)?.[1];
  return {
    events: [
      { key: 'inline', value: inline.map((e) => Number(e.id)) },
      { key: 'history', value: runs[0].history.map((e) => Number(e.id)) },
      ...(count === 33 ? [{ key: 'mentions', value: Number(mentions) }] : []),
    ],
    raw: {
      composed: true,
      startupFailure: startupFailure ? { ...startupFailure, record: undefined } : undefined,
      messages,
      result: { inline, reference: runs[0].reference },
      history: runs[0].history,
      marker,
      runs: runs.map(({ record, ...r }) => r),
      deniedHistory: runs.length === 2 && runs[1].history.length === 0,
    },
    records: [...runs.map((r) => r.record), ...(startupFailure ? [startupFailure.record] : [])],
  };
}
