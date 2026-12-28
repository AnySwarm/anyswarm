import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defineSwarm } from '@anyswarm/core/build';
import { createHost } from '@anyswarm/core/run';
import { openRecord } from '@anyswarm/core/analysis';
import { sessionProfile, type SessionEvent } from '@anyswarm/core/sessions';
import {
  groupBatch,
  groupHistoryInput,
} from '../../../../examples/swarm-program/expressiveness/reference/agensh/delivery.js';
import { provision } from '../../../expressiveness/provision.js';
import { controlledResponses, prompts, type ModelInput } from '../loopback.js';
import type { Packet, Sample } from '../../model.js';

type Tool = { name?: string; tools?: Tool[]; parameters?: { properties?: Record<string, unknown> } };
const tools = (items: Tool[]): Tool[] => items.flatMap((item) => [item, ...tools(item.tools ?? [])]);
/** The recipient reads the advertised file from its own Docker project through
 * the installed native client. Removing the staged file is a separate run. */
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
  const batch = await groupBatch(messages, join(p.work, 'public-host-history'), 'worker2');
  const staged =
    batch.path && batch.reference
      ? [{ reference: batch.reference, body: await readFile(batch.path, 'utf8') }]
      : [];
  const runs: Array<{
    missing: boolean;
    inputs: ModelInput[];
    native: SessionEvent[];
    history: Array<{ id: string; text: string }>;
    report: unknown;
    record: string;
    proof: unknown;
  }> = [];
  for (const missing of batch.path ? [false, true] : [false]) {
    const dir = join(p.work, missing ? 'missing-history' : 'recipient');
    const deployment = await provision('docker', dir, { image });
    let history: Array<{ id: string; text: string }> = [];
    const native: SessionEvent[] = [];
    const endpoint = await controlledResponses(
      (body, ordinal) => {
        if (ordinal === 1) {
          const data = JSON.parse(prompts(body).at(-1)!);
          if (JSON.stringify(data).includes(marker) !== (count === 32))
            throw Error('Private marker inline boundary');
          if (!batch.reference) return 'Read all 32 inline group messages.';
          const available = tools((body as unknown as { tools: Tool[] }).tools);
          const shell = available.find((t) =>
            ['exec_command', 'shell_command', 'shell', 'bash'].includes(t.name ?? ''),
          );
          if (!shell) throw Error('Recipient native shell not available');
          const key = Object.hasOwn(shell.parameters?.properties ?? {}, 'cmd') ? 'cmd' : 'command';
          const script =
            "const f=require('node:fs');const rows=f.readFileSync(process.argv[1],'utf8').trim().split('\\n').map(JSON.parse);console.log('HISTORY_'+Buffer.from(JSON.stringify(rows)).toString('base64'))";
          return {
            name: shell.name!,
            args: { [key]: 'node -e ' + JSON.stringify(script) + ' ' + JSON.stringify(batch.reference) },
          };
        }
        const output = JSON.stringify(body.input),
          match = output.match(/HISTORY_([A-Za-z0-9+/=]+)/);
        if (match) history = JSON.parse(Buffer.from(match[1], 'base64').toString('utf8'));
        return history.length ? 'Read the advertised complete group history.' : 'History could not be read.';
      },
      6,
      false,
      deployment.listen,
    );
    const base = deployment.connect(Number(new URL(endpoint.baseUrl).port));
    const environment = {
      ...base,
      execute: (
        lease: Parameters<typeof base.execute>[0],
        command: Parameters<typeof base.execute>[1],
        io: Parameters<typeof base.execute>[2],
      ) => {
        const frame = groupHistoryInput(command, missing ? [] : staged, io.input);
        return base.execute(lease, frame.command, { ...io, input: frame.input });
      },
    };
    const profile = sessionProfile({
      environment,
      command: deployment.command,
      settings: {
        backend: 'codex',
        model: 'fidelity-history',
        effort: 'medium',
        apiKey: 'controlled-only',
        baseUrl: endpoint.baseUrl,
        workspace: 'writable',
      },
      tools: [],
      observe: (event) => native.push(event),
    });
    const program = defineSwarm<null>({
      name: 'group-history-recipient',
      async setup(s) {
        const agent = await s.spawn({ name: 'worker2', profile: 'peer' }, { requestId: 'peer' });
        await s.activate(
          agent,
          JSON.stringify({ actor: 'worker2', inline: batch.inline, history: batch.reference ?? null }),
          { requestId: 'receive' },
        );
      },
    });
    const handle = await createHost({ profiles: { peer: profile } }).start(
      program,
      null,
      {
        maxMembers: 1,
        maxConcurrent: 1,
        maxQueue: 1,
        maxActivations: 1,
        maxSubscriptions: 0,
        maxRedeliveries: 0,
        turnMs: 30000,
        deadlineMs: 45000,
      },
      { requestId: 'history' },
    );
    try {
      const snap = await handle.snapshot();
      if (!(snap.state as { quiescent: boolean }).quiescent)
        for await (const fact of handle.watch(handle.run, { after: snap.cursor })) {
          if (fact.kind === 'activation.failed') throw Error('Recipient client failed');
          if (fact.kind === 'run.quiescent') break;
        }
      await handle.stop({ requestId: 'done' });
      const report = await handle.result(),
        record = Buffer.from(await handle.exportRecord()).toString('utf8');
      if (
        openRecord(Buffer.from(record)).verify().verdict !== 'consistent' ||
        report.resources !== 'released'
      )
        throw Error('History recipient incomplete');
      if (batch.path && !missing && (history.length !== count || history[0].text.indexOf(marker) < 0))
        throw Error('Worker history witness failed');
      if (missing && history.length) throw Error('Missing history witness did not fail');
      runs.push({
        missing,
        inputs: endpoint.trace.requests,
        native,
        history,
        report,
        record,
        proof: deployment.proof,
      });
    } finally {
      await writeFile(
        join(p.work, missing ? 'history-missing.json' : 'history-present.json'),
        JSON.stringify({ native, requests: endpoint.trace.requests, history }),
        { mode: 0o600 },
      );
      await handle.stop({ requestId: 'cleanup' });
      await endpoint.close();
      await deployment.close();
    }
  }
  return {
    events: [
      { key: 'inline', value: batch.inline.map((e) => Number(e.id)) },
      { key: 'history', value: runs[0].history.map((e) => Number(e.id)) },
      ...(batch.path ? [{ key: 'mentions', value: batch.mentions }] : []),
    ],
    raw: {
      messages,
      result: { ...batch, path: batch.reference },
      history: runs[0].history,
      marker,
      runs: runs.map(({ record, ...run }) => run),
      deniedHistory: runs.length === 2 && runs[1].history.length === 0,
    },
    records: runs.map((r) => r.record),
  };
}
