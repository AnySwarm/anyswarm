import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fork } from 'node:child_process';
import { readdirSync, realpathSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import type { Request } from './contracts.js';
import { paths, proof, readState, runsDir } from './store.js';
import { validate, runPattern } from './validate.js';

type Result = Record<string, unknown>;
type Response = { result: Result } | { error: string };

function launch(request: Request): Promise<Result> {
  return new Promise((resolve, reject) => {
    const run = randomBytes(12).toString('hex');
    const child = fork(new URL('./server.js', import.meta.url), [run], {
      detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [],
    });
    const timeout = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('Controller startup timed out. Check run ' + run));
    }, 15_000);
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('exit', () => { clearTimeout(timeout); reject(new Error('Swarm controller exited during startup')); });
    child.once('message', (reply: Response) => {
      clearTimeout(timeout);
      child.unref();
      if (child.connected) child.disconnect();
      if ('error' in reply) reject(new Error(reply.error));
      else resolve(reply.result);
    });
    child.send(request);
  });
}

function query(request: Request): Promise<Result> {
  return new Promise((resolve, reject) => {
    const { port, secret } = JSON.parse(readFileSync(paths(request.run!).endpoint, 'utf8'));
    const nonce = randomBytes(32).toString('hex');
    const socket = connect({ port, host: '127.0.0.1' });
    socket.setTimeout(60_000, () => socket.destroy(new Error('Controller timed out. Check status before retrying.')));
    socket.once('error', reject);
    socket.once('connect', () => socket.write(nonce + '\n'));
    let data = '';
    socket.setEncoding('utf8');
    let authenticated = false;
    socket.on('data', chunk => {
      data += chunk;
      if (authenticated) return;
      if (data.length > 65) return socket.destroy(new Error('Invalid controller greeting'));
      if (!data.endsWith('\n')) return;
      if (data !== proof(secret, nonce) + '\n') return socket.destroy(new Error('Unrecognized controller'));
      authenticated = true;
      data = '';
      socket.write(JSON.stringify({ secret, request }) + '\n');
    });
    socket.once('end', () => {
      if (!authenticated) return reject(new Error('Controller disconnected before authentication'));
      try {
        const reply: Response = JSON.parse(data);
        if ('error' in reply && typeof reply.error === 'string') return reject(new Error(reply.error));
        if (!('result' in reply) || !reply.result || typeof reply.result !== 'object' ||
            reply.result.run !== request.run) throw new Error('Invalid controller response');
        resolve(reply.result);
      } catch { reject(new Error('Incomplete controller response. Inspect this run before retrying.')); }
    });
  });
}

async function current(request: Request, cwd: string): Promise<Result> {
  const run = request.run!;
  let record;
  try { record = readState(run); } catch { throw new Error('Unknown run in this project'); }
  if (record.cwd !== cwd || record.run !== run) throw new Error('Unknown run in this project');
  if (record.status !== 'closed') {
    try { return await query(request); }
    catch (error) {
      if (request.action !== 'list' && !['ECONNREFUSED', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      record = readState(run);
      if (record.status !== 'closed') record.status = 'unreachable';
    }
  }
  if (request.action === 'list' || (request.action === 'close' && record.status === 'closed')) {
    for (const member of record.members) delete member.output;
    return record;
  }
  if (request.action === 'inspect') {
    const member = record.members.find((item: { id: string }) => item.id === request.member);
    if (!member) throw new Error('Unknown member');
    return { run, status: record.status, member, recorded: true };
  }
  throw new Error('Run is ' + record.status + '. Inspect the local record before starting another.');
}

export async function execute(request: Request): Promise<Result> {
  if (process.env.ANYSWARM_MEMBER) throw new Error('Only the initiating session may control the swarm');
  if (process.platform === 'win32') throw new Error('Local swarms require Linux or macOS');
  validate(request);
  const cwd = realpathSync(process.cwd());
  if (request.action === 'create' || request.action === 'start') {
    const home = homedir();
    const codexHome = resolve(process.env.CODEX_HOME ?? join(home, '.codex'));
    if (cwd === '/' || cwd === home || cwd === codexHome || cwd.startsWith(codexHome + sep) ||
        runsDir() === cwd || runsDir().startsWith(cwd + sep) || cwd.startsWith(runsDir() + sep))
      throw new Error('Start from a project directory outside the agent and swarm state directories');
    return launch(request);
  }
  if (request.run) return current(request, cwd);
  const runs: Result[] = [];
  for (const run of readdirSync(runsDir()).filter(id => runPattern.test(id))) {
    try {
      const record = readState(run);
      if (record.cwd !== cwd) continue;
      const { status, backend, createdAt, tokens } = await current({ action: 'list', run }, cwd);
      runs.push({ run, status, backend, createdAt, tokens });
    } catch { /* Incomplete or inaccessible entries never authorize a control request. */ }
  }
  return { cwd, runs: runs.sort((a, b) => Number(b.createdAt) - Number(a.createdAt)) };
}
