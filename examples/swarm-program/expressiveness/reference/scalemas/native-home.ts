/** Deployment bootstrap: keep the actual native worker and Agent identity intact,
 * while preventing its persistent thread from accumulating superseded history. */
import { spawn } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { SessionCommand } from '@anyswarm/core/sessions';

const scope = process.env.SCALEMAS_NATIVE_HOME;
const home = process.env.HOME;
if (!scope || !/^[a-f0-9-]{36}$/.test(scope) || !home) throw Error('Invalid native HOME scope');
const privateHome = join(home, 'scalemas-turns', scope);
await mkdir(privateHome, { recursive: true, mode: 0o700 });
try {
  const command: SessionCommand = JSON.parse(process.env.SCALEMAS_NATIVE_COMMAND ?? 'null');
  const child = spawn(command.command, [...(command.args ?? [])], {
    stdio: 'inherit',
    env: { PATH: process.env.PATH, ...command.env, HOME: privateHome },
  });
  process.exitCode = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve(code ?? 1));
  });
} finally {
  await rm(privateHome, { recursive: true, force: true });
}
