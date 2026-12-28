import { spawn } from 'node:child_process';
import { open, unlink, writeFile } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { trialRoute, type RequestReceipt } from '../../expressiveness/route.js';
import { log, type Options } from './types.js';

export interface Source {
  interpreter: string;
  launcher: string;
  checkout: string;
  task?: string;
}

/** Run only the pinned original launcher. Its own work clock drives the team.
 * This outer route has one opaque ticket for the team's private scoped gateway.
 * Per-worker attribution remains the upstream launcher's responsibility. */
export async function source(options: Options, config: Source) {
  const { directory, id } = options;
  const receipts: RequestReceipt[] = [];
  const route = await trialRoute({
    ...options,
    listen: '127.0.0.1',
    startOnRequestMs: options.durationMs,
    observe: (r) => {
      receipts.push(r);
      log(directory, 'provider', r);
    },
  });
  const credential = join(directory, 'relay-ticket');
  const file = await open(join(directory, 'source.log'), 'wx', 0o600);
  try {
    await writeFile(credential, route.issue('team', 'original-gateway'), { flag: 'wx', mode: 0o600 });
    const args = [
      '-B',
      config.launcher,
      'run',
      '--work',
      id === 'source-L' ? join(dirname(directory), 'l-live-' + basename(directory)) : join(directory, 'original'),
      '--seconds',
      String(options.durationMs / 1000),
      '--relay-url',
      route.baseUrl,
      '--relay-token-file',
      credential,
    ];
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: directory,
      TZ: 'UTC',
      LC_ALL: 'C.UTF-8',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      PYTHONDONTWRITEBYTECODE: '1',
      HF_HUB_OFFLINE: '1',
    };
    if (id === 'source-L') {
      if (!config.task) throw Error('Supply pinned task data');
      args.push('--image', options.image, '--task', config.task);
      env.LEGION_REF = config.checkout;
    } else {
      env.AGENSH_REF = config.checkout;
      args.push('--source', config.checkout, '--start-marker', join(directory, 'start.json'));
    }
    const processHandle = spawn(config.interpreter, args, {
      env,
      cwd: directory,
      stdio: ['ignore', file.fd, file.fd],
      timeout: options.durationMs + 1_200_000,
      killSignal: 'SIGTERM',
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      processHandle.once('error', reject);
      processHandle.once('close', resolve);
    });
    return { id, code, receipts };
  } finally {
    await route.close();
    await file.close();
    await unlink(credential);
  }
}
