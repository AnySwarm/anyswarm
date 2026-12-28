// A native ACP client starts this private MCP server over stdio. Its socket is
// scoped to the current activation and disappears when the Worker exits.
import { connect } from 'node:net';
import { createInterface } from 'node:readline';

const socket = process.env.ANYSWARM_NATIVE_SOCKET;
const token = process.env.ANYSWARM_NATIVE_TOKEN;
if (!socket || !token) throw Error('UNAVAILABLE');
const peer = connect(socket);
const remote = createInterface({ input: peer, crlfDelay: Infinity });
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
peer.on('error', () => { process.exitCode = 1; input.close(); process.stdin.destroy(); });
remote.on('line', line => process.stdout.write(line + '\n'));
remote.once('close', () => { input.close(); process.stdin.destroy(); });
input.on('line', line => {
  if (Buffer.byteLength(line) > 16 * 1024 * 1024) { peer.destroy(); return; }
  try {
    const frame = JSON.parse(line);
    peer.write(JSON.stringify({ token, frame }) + '\n');
  } catch { peer.destroy(); }
});
input.once('close', () => peer.end());
