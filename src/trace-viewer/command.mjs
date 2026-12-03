import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { defaultRunRoot } from './run-root.mjs';

export const traceUsage = [
  'Usage: anyswarm trace [--root <runs-dir>] [--port 8787] [--open]',
  '       anyswarm trace <runs-dir> [--port 8787] [--open]',
  'Default root: ${XDG_STATE_HOME:-$HOME/.local/state}/anyswarm/runs',
].join('\n');

function openBrowser(url) {
  const command = process.platform === 'darwin'
    ? ['open', [url]]
    : process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : ['xdg-open', [url]];
  try {
    const child = spawn(command[0], command[1], { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    /* Headless environments may have no browser opener. */
  }
}

export function formatSshHint(port, env = process.env) {
  if (!(env.SSH_CONNECTION || env.SSH_CLIENT)) return null;
  return [
    'Remote SSH session detected. From your local machine, reuse the destination and options you used to sign in:',
    `  ssh -N -L ${port}:127.0.0.1:${port} your-ssh-alias`,
    'Replace your-ssh-alias with your usual destination and include any custom port or jump host options.',
  ].join('\n');
}

/** Launch the optional trace subcommand after the host dispatches it. */
export async function runTraceCommand(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      port: { type: 'string', default: '8787' },
      open: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(traceUsage);
    return null;
  }
  const root = values.root ?? positionals[0] ?? defaultRunRoot();
  if (!root) throw new Error('--root must not be empty');
  if (positionals.length > 1) {
    throw new Error('Unexpected positional argument: ' + positionals[1]);
  }
  const port = Number(values.port);
  if (!/^\d+$/.test(values.port) || port > 65535) {
    throw new Error('--port must be an integer from 0 to 65535');
  }

  const { startTraceServer } = await import('./server.mjs');
  let viewer;
  try {
    viewer = await startTraceServer({ root, port });
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      throw new Error(`Port ${port} is already in use on 127.0.0.1. Retry with --port 0 or another port.`);
    }
    throw error;
  }
  console.log('AnySwarm Trace Viewer listening at ' + viewer.url);
  console.log('Run root: ' + viewer.root);
  const actualPort = new URL(viewer.url).port;
  const sshHint = formatSshHint(actualPort);
  if (sshHint) console.log(sshHint);
  if (values.open && !sshHint) openBrowser(viewer.url);
  return viewer;
}
