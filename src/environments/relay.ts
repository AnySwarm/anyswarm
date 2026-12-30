// Trusted control service for one sandbox. The native command runs as a separate UID.
// Management credentials are erased from the environment before any child is launched.
import { execFileSync } from 'node:child_process';
import { directoryIdentity, prepareWorkspace } from './workspace.js';
import { createRelayServer } from './relay-server.js';
import { localWorktree } from './local.js';
import { requireValue } from './common.js';

const token = process.env.ANYSWARM_ENV_TOKEN;
const port = Number(process.env.ANYSWARM_ENV_PORT ?? '49321');
requireValue(typeof token === 'string' && token.length >= 32);
requireValue(Number.isSafeInteger(port) && port > 0 && port < 65536);
delete process.env.ANYSWARM_ENV_TOKEN;
const environment = localWorktree({
  root: '/var/lib/anyswarm/leases',
  projectsRoot: '/workspace/projects',
  user: { uid: 1000, gid: 1000 },
  maxBytes: 16 * 1024 * 1024,
});
async function mountedProject(id: string) {
  requireValue(/^[a-f0-9-]{36}$/.test(id));
  const directory = '/project';
  process.chdir(directory);
  const project = await prepareWorkspace({ kind: 'borrowed', directory });
  // Check the command identity, not root's DAC_OVERRIDE, before advertising access.
  execFileSync(
    process.execPath,
    [
      '-e',
      `
    const f=require('node:fs'), name='.check-'+require('node:crypto').randomUUID();
    f.readdirSync('.');
    f.writeFileSync(name,'ok',{flag:'wx'});
    try { if(f.readFileSync(name,'utf8')!=='ok') process.exitCode=1; }
    finally { f.unlinkSync(name); }
  `,
    ],
    { uid: 1000, gid: 1000, timeout: 5000, env: {} },
  );
  return {
    project,
    mount: {
      id,
      directory: process.cwd(),
      identity: directoryIdentity(directory),
      protocol: 'workspace-v1' as const,
      mode: 'rw' as const,
    },
  };
}
const id = process.env.ANYSWARM_PROJECT_ID;
delete process.env.ANYSWARM_PROJECT_ID;
const relay = createRelayServer(environment, token, id ? await mountedProject(id) : undefined);
relay.server.listen(port, '0.0.0.0');
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    void relay.close();
  });
