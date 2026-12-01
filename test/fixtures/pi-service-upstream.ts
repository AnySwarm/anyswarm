import { createServer } from 'node:http';
import { once } from 'node:events';

export async function createServiceToolsUpstream(t: any, choose: (body: any, count: number) => any) {
  const requests: any[] = [];
  let failure: unknown;
  const server = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push(body);
      const item = choose(body, requests.length);
      const result = { id: `response_${requests.length}`, object: 'response', model: 'k3', status: 'completed',
        output: [item], usage: { input_tokens: 20, output_tokens: 20, total_tokens: 40 } };
      const frame = (type: string, fields: any) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(frame('response.created', { response: { ...result, status: 'in_progress', output: [] } }) +
        frame('response.output_item.added', { output_index: 0, item: item.type === 'function_call' ? { ...item, arguments: '' } : { ...item, content: [] } }) +
        (item.type === 'function_call' ? frame('response.function_call_arguments.delta', { output_index: 0, item_id: item.id, delta: item.arguments }) :
          frame('response.output_text.delta', { output_index: 0, item_id: item.id, content_index: 0, delta: item.content[0].text })) +
        frame('response.output_item.done', { output_index: 0, item }) + frame('response.completed', { response: result }));
    } catch (error) { failure = error; response.writeHead(400); response.end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  return { requests, url: `http://127.0.0.1:${(server.address() as any).port}/v1`, get failure() { return failure; } };
}
export const serviceToolCompletion = { type: 'message', id: 'answer', role: 'assistant', status: 'completed',
  content: [{ type: 'output_text', text: 'SERVICE_VERIFIED', annotations: [] }] };

