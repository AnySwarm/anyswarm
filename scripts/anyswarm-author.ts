import { spawn } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function runSourceCommand(command: { entryPath: string; args: readonly string[] }, cwd: string): Promise<number> {
  const entry = await realpath(resolve(cwd, command.entryPath));
  const runner = fileURLToPath(new URL('./anyswarm-source-runner.js', import.meta.url));
  const child = spawn(process.execPath, ['--enable-source-maps', runner, entry, ...command.args], { cwd, stdio: 'inherit' });
  const interrupt = () => { child.kill('SIGINT'); };
  const terminate = () => { child.kill('SIGTERM'); };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);
  try {
    return await new Promise<number>((done, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => done(code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1)));
    });
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
  }
}

export { ejectSourceCommand } from './anyswarm-eject.js';
