import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { teamRepository, type GitEvent } from '../../../benchmarks/expressiveness/git/server.js';
import { gitSeed, cloneCommand } from '../../../benchmarks/expressiveness/git/team.js';

const exec = promisify(execFile);

test('the real team helper leaves no loser lock and binds a module to its authenticated winner', async t => {
  const root = await mkdtemp(join(tmpdir(), 'trial-job-'));
  const history: GitEvent[] = [];
  const repo = await teamRepository({ directory: join(root, 'remote'), listen: '127.0.0.1',
    ...gitSeed('G0'), observe: row => history.push(row) });
  t.after(async () => { await repo.close(); await rm(root, { recursive: true, force: true }); });
  const clients = await Promise.all(['first', 'second'].map(async agent => {
    const path = await mkdtemp(join(root, agent + '-'));
    const config = cloneCommand(repo.url, agent, repo.authorize(agent));
    const run = async (command: string, ...args: string[]) =>
      exec(command, args, { cwd: path, env: { HOME: path, PATH: process.env.PATH, ...config.env }, timeout: 12000 });
    await run(config.command, ...(config.args ?? []));
    return { path, job: (...args: string[]) => run('/usr/bin/python3', 'job.py', ...args) };
  }));
  const [first, second] = clients;
  await first.job('claim', 'parser');
  await assert.rejects(second.job('claim', 'parser'));
  await second.job('claim', 'lexer');
  for (const [who, task] of [[first, 'parser'], [second, 'lexer']] as const) {
    await writeFile(join(who.path, task + '.mjs'), '// contribution\n');
    await who.job('publish', task);
  }
  repo.seal();
  const target = join(root, 'out');
  await repo.exportTree(target);
  const pushes = history.filter(e => e.kind === 'push' && e.accepted);
  assert.deepEqual(pushes.map(e => e.agent), ['first','second','first','second']);
  assert.deepEqual(pushes.flatMap(e => e.released), ['parser','lexer']);
  assert.ok(history.some(e => e.kind === 'attempt' && e.phase === 'rejected' && e.task === 'parser' && e.agent === 'second'));
});
