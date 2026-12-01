import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

const [storagePath, port] = process.argv.slice(2);
if (!storagePath || !port) throw new Error('Usage: process-server.js <absolute-storage-path> <port>');
if (!existsSync(storagePath)) {
  writeFileSync(storagePath, JSON.stringify({ message: 'A committed process finding' }), { flag: 'wx', flush: true, mode: 0o600 });
}
const server = createServer((request, response) => {
  if (request.method !== 'GET' || request.url !== '/state') {
    response.writeHead(404).end();
    return;
  }
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify({ ...JSON.parse(readFileSync(storagePath, 'utf8')), pid: process.pid }));
});
server.listen(Number(port), '127.0.0.1', () => process.send?.({ ready: true, pid: process.pid }));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
