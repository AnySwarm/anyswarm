// Trusted child of processExecutor. Only this translator receives its port.
// The native command receives application input and the explicitly selected environment.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Json } from '../contracts/sdk.js';
import type { SessionCommand } from '../contracts/session.js';

type Start = { command: SessionCommand; input: string; project: string; home: string; user?: { uid: number; gid: number } };
const reader = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]();
async function read() {
  const value = await reader.next();
  if (value.done) throw Error('Disconnected');
  return JSON.parse(value.value);
}
try {
  const { cause: { value } } = await read() as { cause: { value: Start } };
  const child = spawn(value.command.command, [...(value.command.args ?? [])], {
    cwd: value.project,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...value.command.env, HOME: value.home, TMPDIR: value.home },
    ...(value.user ? { uid: value.user.uid, gid: value.user.gid } : {}),
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.stdin.on('error', () => {});
  const closed = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => resolve(code));
  });
  child.stdin.write(value.input + '\n');
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let count = 0;
  for await (const line of output) {
    process.stdout.write(JSON.stringify({ method: 'invoke', args: [null, 'line', { line }, { requestId: 'line-' + count++ }] }) + '\n');
    const reply = await read() as { ok: boolean; value?: { value: Json } };
    if (!reply.ok) throw Error('Transport rejected');
    if (typeof reply.value?.value === 'string') child.stdin.write(reply.value.value + '\n');
  }
  process.exitCode = (await closed) === 0 ? 0 : 1;
} catch {
  process.exitCode = 1;
} finally {
  process.stdin.destroy();
}
