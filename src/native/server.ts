import { createServer } from 'node:net';
import { Controller } from './controller.js';
import type { Request } from './contracts.js';
import { randomBytes } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { paths, persist, proof } from './store.js';
import { validate } from './validate.js';

process.umask(0o077);
const run = process.argv[2];
const location = paths(run);
let controller: Controller;
const secret = randomBytes(32).toString('hex');
function failure(error: unknown) {
  return { error: error instanceof Error ? error.message : 'Controller request failed' };
}

const server = createServer(socket => {
  socket.setEncoding('utf8');
  socket.setTimeout(5_000, () => socket.destroy());
  socket.on('error', () => socket.destroy());
  let buffer = '';
  let greeted = false;
  async function receive(chunk: string) {
    buffer += chunk;
    if (buffer.length > 101_000) return socket.destroy();
    if (!buffer.includes('\n')) return;
    if (!greeted) {
      if (!/^[a-f0-9]{64}\n$/.test(buffer)) return socket.destroy();
      greeted = true;
      socket.write(proof(secret, buffer.slice(0, -1)) + '\n');
      buffer = '';
      return;
    }
    socket.setTimeout(65_000);
    socket.off('data', receive);
    try {
      const frame = JSON.parse(buffer);
      if (frame?.secret !== secret) return socket.destroy();
      const input: Request = frame.request;
      validate(input);
      if (input.run !== run) throw new Error('Mismatched run');
      const result = await controller.dispatch(input);
      socket.end(JSON.stringify({ result }));
    } catch (error) { socket.end(JSON.stringify(failure(error))); }
  }
  socket.on('data', receive);
});

process.once('message', (request: Request) => {
  try {
    validate(request);
    if (request.action !== 'start' && request.action !== 'create') throw new Error('Invalid initialization');
    server.once('error', error => {
      if (controller) void controller.close('listener failed');
      else process.send?.(failure(error));
    });
    server.listen(0, '127.0.0.1', () => {
      try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Cannot locate controller');
        controller = new Controller(run, request, () => {
          server.close();
          try { unlinkSync(location.endpoint); } catch { /* endpoint was removed */ }
        });
        persist(location.endpoint, JSON.stringify({ port: address.port, secret }));
        for (const signal of ['SIGTERM', 'SIGINT'] as const)
          process.on(signal, () => void controller.close(signal));
        const result = request.action === 'start' ? controller.spawn(request) : controller.dispatch({ action: 'list', run });
        Promise.resolve(result).then(state => process.send?.({ result: state }, error => {
          if (error) void controller.close('launch disconnected');
        }));
      } catch (error) {
        server.close();
        process.send?.(failure(error));
      }
    });
  } catch (error) { process.send?.(failure(error)); }
});
