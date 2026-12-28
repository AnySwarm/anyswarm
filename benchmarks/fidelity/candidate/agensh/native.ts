import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineSwarm } from '@anyswarm/core/build';
import { createHost } from '@anyswarm/core/run';
import { openRecord } from '@anyswarm/core/analysis';
import { sessionProfile, localWorktree, type SessionEvent } from '@anyswarm/core/sessions';
import {
  NoticeBroker,
  noticeEnvironment,
  type ReplyDelivery,
} from '../../../../examples/swarm-program/expressiveness/reference/agensh/notices.js';
import type { Packet, Sample } from '../../model.js';
function send(res: ServerResponse, index: number, name: string | undefined) {
  const item = name
    ? {
        type: 'function_call',
        id: 'fc-' + index,
        call_id: 'call-' + index,
        name,
        arguments: '{}',
        status: 'completed',
      }
    : {
        type: 'message',
        id: 'msg-' + index,
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: 'observed', annotations: [] }],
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
      item: { ...item, status: 'in_progress', ...(name ? { arguments: '' } : { content: [] }) },
    },
    ...(!name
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
    res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
  res.end();
}
export async function nativeNoticeProbe(p: Packet): Promise<Sample> {
  const binary = process.env.FIDELITY_CODEX;
  if (!binary)
    return {
      events: [],
      raw: { dependency: 'FIDELITY_CODEX' },
      blocked: 'An absolute isolated native Codex executable is required',
    };
  let now = 0;
  const broker = new NoticeBroker(join(p.work, 'notices.sqlite'), () => now, 1000),
    marker = String(p.input.marker ?? 'notice-marker'),
    interrupt = p.input.interrupt === true;
  broker.enqueue('worker2', { id: 'e1', kind: 'direct-message', text: marker });
  broker.enqueue('worker2', { id: 'g1', kind: 'board-gist', text: 'board-' + marker, gist: 1 });
  broker.enqueue('worker2', { id: 'group', kind: 'group', text: String(p.input.group ?? 'group-marker') });
  const requests: Record<string, unknown>[] = [],
    events: SessionEvent[] = [],
    prepared: ReplyDelivery[] = [],
    delivered: ReplyDelivery[] = [];
  let before: number[] = [];
  let error = '';
  const provider = createServer(async (req, res) => {
    try {
      if (req.url !== '/v1/responses' || req.method !== 'POST') throw Error('Unexpected loopback request');
      let text = '';
      for await (const chunk of req) text += chunk;
      const body = JSON.parse(text) as Record<string, unknown>;
      requests.push(body);
      if (requests.length > 2) throw Error('Bounded local exchange exceeded');
      send(res, requests.length, requests.length === 1 ? 'probe' : undefined);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Provider failure';
      res.writeHead(400).end();
    }
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const base = localWorktree({ root: join(p.work, 'leases'), stopMs: 2500 });
  const environment = noticeEnvironment(base, broker, () => 'worker2', {
    async prepared(delivery) {
      prepared.push(delivery);
      before = broker.shown('worker2');
      if (interrupt) throw Error('Controlled interruption before native emission');
    },
    delivered: (delivery) => delivered.push(delivery),
  });
  const profile = sessionProfile({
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
    },
    settings: {
      backend: 'codex',
      model: 'native-test',
      effort: 'medium',
      apiKey: 'local-only-no-external-value',
      baseUrl: 'http://127.0.0.1:' + (provider.address() as AddressInfo).port + '/v1',
      workspace: 'tools-only',
      binary,
    },
    tools: [
      {
        name: 'probe',
        description: 'Read fixture state.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        target: { medium: 'infrastructure', topic: 'state', op: 'probe' },
      },
    ],
    observe: (event) => events.push(event),
  });
  const host = createHost({
    profiles: { peer: profile },
    attached: {
      infrastructure: () => ({
        capabilities: [],
        manifest: { probe: { topic: 'state', effect: 'read' } },
        async invoke() {
          return { value: { content: [{ type: 'text', text: 'base-text' }] }, effect: 'none' };
        },
        async disconnect() {},
      }),
    },
  });
  const program = defineSwarm<null>({
    name: 'notice-roundtrip',
    async setup(s) {
      const medium = await s.mount(
        'infrastructure',
        { adapter: 'infrastructure', ownership: 'attached', config: {} },
        { requestId: 'mount' },
      );
      const member = await s.spawn({ name: 'worker2', profile: 'peer' }, { requestId: 'member' });
      await s.bind(member, medium, [{ topic: 'state', ops: ['probe'] }], { requestId: 'grant', ifVersion: 0 });
      await s.activate(member, 'Read fixture state once and report completion.', { requestId: 'start' });
    },
    async controller(c) {
      const snap = await c.snapshot();
      for await (const event of c.watch(c.run, { after: snap.cursor, signal: c.signal })) {
        if (event.kind === 'activation.settled') return c.finish(null, { requestId: 'finish' });
        if (event.kind === 'activation.failed') throw Error('Controlled native transport failed');
      }
    },
  });
  let handle: Awaited<ReturnType<typeof host.start>> | undefined;
  try {
    handle = await host.start(
      program,
      null,
      {
        maxMembers: 1,
        maxConcurrent: 1,
        maxQueue: 1,
        maxActivations: 1,
        maxSubscriptions: 0,
        maxRedeliveries: 0,
        deadlineMs: 30000,
        turnMs: 20000,
      },
      { requestId: 'notice-run' },
    );
    const report = await handle.result();
    const bytes = await handle.exportRecord();
    if (report.resources !== 'released' || openRecord(bytes).verify().verdict !== 'consistent')
      throw Error('Native run did not clean up consistently');
    if (error) throw Error(error);
    if (!prepared.length) throw Error('Native client did not invoke the bound probe: ' + JSON.stringify(events));
    const output = (requests[1]?.input as Array<{ type?: string; output?: string }> | undefined)?.find(
      (frame) => frame.type === 'function_call_output',
    )?.output;
    const content = output
      ? (JSON.parse(output) as { content: Array<{ text: string }> }).content.map((part) => part.text)
      : [];
    const shown = broker.shown('worker2');
    let values: Record<string, unknown>;
    if (p.id === 'A04' && interrupt) {
      const lease = broker.state('worker2', 'e1');
      now = 1001;
      values = {
        shownBeforeEmission: before,
        lease: lease === 'leased' ? 'held' : lease,
        redelivery: broker.claim('worker2')?.notices.map((n) => n.id) ?? [],
      };
    } else if (p.id === 'A04') {
      now = 1001;
      values = {
        toolContent: content,
        shownAfterEmission: shown,
        redelivery: broker.claim('worker2')?.notices.map((n) => n.id) ?? [],
      };
    } else if (p.vector === 'native-input') {
      const input = JSON.stringify(requests[1]?.input);
      if (!input.includes(marker) || !input.includes('board-' + marker))
        throw Error('Native follow-up input missed transported notices');
      values = {
        nativeMessageKinds: prepared[0].lease.notices.map((n) => n.kind),
        toolContent: content,
        turns: events.filter((e) => e.type === 'session').length,
      };
    } else
      values = {
        toolContent: content,
        noticeIds: prepared[0].lease.notices.map((n) => n.id),
        shown,
        groupStillQueued: broker.state('worker2', 'group'),
      };
    return {
      events: Object.entries(values).map(([key, value]) => ({ key, value })),
      raw: { requests, events, prepared, delivered, report, observedBeforeEmission: before },
      records: [Buffer.from(bytes).toString('utf8')],
    };
  } finally {
    await handle?.stop({ requestId: 'cleanup' });
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
    broker.close();
  }
}
