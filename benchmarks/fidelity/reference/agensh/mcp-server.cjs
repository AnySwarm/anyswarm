'use strict';
const readline = require('node:readline');
const lines = readline.createInterface({ input: process.stdin });
lines.on('line', (line) => {
  let packet;
  try {
    packet = JSON.parse(line);
  } catch {
    return;
  }
  if (packet.id === undefined) return;
  const result =
    packet.method === 'initialize'
      ? {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'fidelity-controlled-infrastructure', version: '1' },
        }
      : packet.method === 'tools/list'
        ? {
            tools: [
              {
                name: 'probe',
                description: 'Read the independent fixture state.',
                annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
                inputSchema: { type: 'object', properties: {}, additionalProperties: false },
                outputSchema: { type: 'object', properties: { status: { type: 'string' } } },
              },
            ],
          }
        : packet.method === 'tools/call'
          ? { content: [{ type: 'text', text: 'base-text' }], structuredContent: { status: 'base-text' } }
          : {};
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: packet.id, result }) + '\n');
});
