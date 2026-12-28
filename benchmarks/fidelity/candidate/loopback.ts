import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type ModelInput = {
  model: string;
  input: Array<{
    role?: string;
    content?: string | { text?: string }[];
    type?: string;
    call_id?: string;
    output?: string | { type: string; text?: string }[];
  }>;
  tools?: unknown[];
};
export type Decision = string | { name: string; args?: unknown };
export function prompts(request: ModelInput) {
  return request.input
    .filter((item) => item.role === 'user')
    .flatMap((item) =>
      typeof item.content === 'string' ? [item.content] : (item.content ?? []).map((x) => x.text ?? ''),
    )
    .filter((text) => !text.startsWith('<environment_context>'));
}

export function replies(request: ModelInput) {
  return request.input
    .filter((item) => ['custom_tool_call_output', 'function_call_output'].includes(item.type ?? ''))
    .map((item) => {
      const text =
        (typeof item.output === 'string'
          ? item.output
          : item.output?.filter((x) => x.type === 'input_text').at(-1)?.text) ?? '';
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        value = text;
      }
      return { id: item.call_id, value, text };
    });
}

function respond(res: ServerResponse, model: string, n: number, item: Decision, nested: boolean) {
  const final = typeof item === 'string';
  if (!final && !/^[a-zA-Z_]\w*$/.test(item.name)) throw Error('Unexpected tool name');
  const out = final
    ? {
        type: 'message',
        id: 'msg-' + n,
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: item, annotations: [] }],
      }
    : !nested
      ? {
          type: 'function_call',
          id: 'fc-' + n,
          call_id: 'c-' + n,
          name: item.name,
          arguments: JSON.stringify(item.args ?? {}),
          status: 'completed',
        }
      : {
          type: 'custom_tool_call',
          id: 'ct-' + n,
          call_id: 'c-' + n,
          namespace: 'functions',
          name: 'exec',
          input: 'text(await tools.' + item.name + '(' + JSON.stringify(item.args ?? {}) + '));',
          status: 'completed',
        };
  const response = {
    id: 'resp-' + n,
    object: 'response',
    created_at: 1,
    model,
    status: 'completed',
    output: [out],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: {
        ...out,
        status: 'in_progress',
        ...(final ? { content: [] } : nested ? { input: '' } : { arguments: '' }),
      },
    },
    ...(final
      ? [{ type: 'response.output_text.delta', item_id: out.id, output_index: 0, content_index: 0, delta: item }]
      : []),
    { type: 'response.output_item.done', output_index: 0, item: out },
    { type: 'response.completed', response },
  ])
    res.write('event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n');
  res.end();
}

/** Deterministic action source only. The native client originates every input.
 * Preserve received requests and actual call IDs, including rejected actions. */
export async function controlledResponses(
  decide: (request: ModelInput, ordinal: number) => Promise<Decision> | Decision,
  budget = 100,
  nested = true,
  listen = '127.0.0.1',
) {
  const requests: ModelInput[] = [],
    decisions: { ordinal: number; item: Decision }[] = [],
    errors: string[] = [];
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/responses') throw Error('Unexpected local client route');
      let text = '';
      for await (const chunk of req) {
        text += chunk;
        if (text.length > 8_388_608) throw Error('Overlarge request');
      }
      const body: ModelInput = JSON.parse(text);
      const ordinal = requests.push(body);
      if (ordinal > budget) throw Error('Unexpected additional local requests');
      const item = await decide(body, ordinal);
      decisions.push({ ordinal, item });
      respond(res, body.model, ordinal, item, nested);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : 'Unknown local decision');
      if (res.headersSent) res.destroy();
      else res.writeHead(400).end();
    }
  });
  server.listen(0, listen);
  await once(server, 'listening');
  return {
    baseUrl: 'http://' + listen + ':' + (server.address() as AddressInfo).port + '/v1',
    trace: { requests, decisions, errors },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
