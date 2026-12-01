import { createInterface } from 'node:readline';

// JSON-RPC stdout belongs to the MCP transport. Write diagnostics to stderr.
const tools = [{
  name: 'describe',
  description: 'Read the fixed process finding with structured output and an illustrative PNG.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  outputSchema: {
    type: 'object', properties: { message: { type: 'string' } }, required: ['message'], additionalProperties: false,
  },
}];
// Keep the subprocess alive after a lost Controller connection so recovery can
// demonstrate reclaiming its recorded PID identity.
const keepAlive = setInterval(() => {}, 1000);
process.on('SIGTERM', () => { clearInterval(keepAlive); process.exit(0); });
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  let result;
  switch (request.method) {
    case 'initialize':
      result = { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'AnySwarm process findings', version: '1' } };
      break;
    case 'ping': result = {}; break;
    case 'tools/list': result = { tools }; break;
    case 'tools/call':
      if (request.params?.name !== 'describe') {
        result = { isError: true, content: [{ type: 'text', text: 'Unknown tool' }] };
        break;
      }
      result = {
        structuredContent: { message: 'A committed process finding' },
        content: [
          { type: 'text', text: 'A committed process finding' },
          { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1cAAAAASUVORK5CYII=' },
        ],
      };
      break;
    default:
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } }) + '\n');
      continue;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
}
