// Trusted control service for one sandbox. The native command runs as a separate UID.
// Management credentials are erased from the environment before any child is launched.
import { createRelayServer } from './relay-server.js';
import { localWorktree } from './local.js';
import { requireValue } from './common.js';

const token = process.env.ANYSWARM_ENV_TOKEN;
const port = Number(process.env.ANYSWARM_ENV_PORT ?? '49321');
requireValue(typeof token === 'string' && token.length >= 32);
requireValue(Number.isSafeInteger(port) && port > 0 && port < 65536);
delete process.env.ANYSWARM_ENV_TOKEN;
const environment = localWorktree({ root: '/var/lib/anyswarm/leases', projectsRoot: '/workspace/projects', user: { uid: 1000, gid: 1000 }, maxBytes: 16 * 1024 * 1024 });
const relay = createRelayServer(environment, token);
relay.server.listen(port, '0.0.0.0');
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { void relay.close(); });
