// Trusted Git hook. No candidate file or commit message is executed.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export interface HookState {
  repository: string;
  events: string;
  sealed: boolean;
  actors: readonly string[];
  protectedPaths: readonly string[];
  mode: 'locks' | 'shared';
}
export interface TreeFile { path: string; object: string; size: number; mode: string; }
const hash = /^[a-f0-9]{40,64}$/;
export function validPath(path: string) {
  return !!path && !path.includes('\0') && !path.includes('\\') && !path.startsWith('/') && path.split('/').every(part => part !== '' && part !== '.' && part !== '..' && part.toLowerCase() !== '.git') && path !== '.gitmodules';
}
export function git(repository: string, ...args: string[]) {
  return execFileSync('git', ['--git-dir', repository, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...(process.env.GIT_OBJECT_DIRECTORY ? { GIT_OBJECT_DIRECTORY: process.env.GIT_OBJECT_DIRECTORY } : {}), ...(process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES ? { GIT_ALTERNATE_OBJECT_DIRECTORIES: process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES } : {}) } });
}
export function tree(repository: string, revision: string): TreeFile[] {
  if (!hash.test(revision)) throw Error('INVALID_REVISION');
  const files = git(repository, 'ls-tree', '-r', '--long', '-z', revision).split('\0').filter(Boolean).map(line => {
    const match = /^([0-9]{6}) (\w+) ([a-f0-9]+) +([0-9-]+)\t([\s\S]+)$/.exec(line);
    if (!match || !['100644', '100755'].includes(match[1]) || match[2] !== 'blob' || !validPath(match[5])) throw Error('INVALID_TREE');
    const size = Number(match[4]);
    if (!Number.isSafeInteger(size) || size > 8 * 1024 * 1024) throw Error('OVERSIZED_TREE');
    return { path: match[5], object: match[3], size, mode: match[1] };
  });
  if (files.length > 4096 || files.reduce((sum, file) => sum + file.size, 0) > 32 * 1024 * 1024) throw Error('OVERSIZED_TREE');
  return files;
}
export function candidate(state: HookState, actor: string, before: string, after: string, ref: string) {
  if (state.sealed) throw Error('SEALED');
  if (!state.actors.includes(actor)) throw Error('REVOKED');
  if (ref !== 'refs/heads/main' || !hash.test(before) || !hash.test(after) || /^0+$/.test(before) || /^0+$/.test(after)) throw Error('INVALID_REF');
  if (git(state.repository, 'rev-parse', 'refs/heads/main').trim() !== before) throw Error('STALE_HEAD');
  try { git(state.repository, 'merge-base', '--is-ancestor', before, after); }
  catch { throw Error('NON_FAST_FORWARD'); }
  const old = new Map(tree(state.repository, before).map(file => [file.path, file]));
  const next = new Map(tree(state.repository, after).map(file => [file.path, file]));
  const paths = [...new Set([...old.keys(), ...next.keys()])].filter(path => old.get(path)?.object !== next.get(path)?.object || old.get(path)?.mode !== next.get(path)?.mode);
  for (const path of paths) if (state.protectedPaths.some(protectedPath => path === protectedPath || path.startsWith(protectedPath.replace(/\/$/, '') + '/'))) throw Error('PROTECTED_PATH');
  const acquired: string[] = [], released: string[] = [];
  if (state.mode === 'locks') for (const path of paths.filter(path => path.startsWith('current_tasks/'))) {
    const task = path.slice('current_tasks/'.length);
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(task)) throw Error('INVALID_LOCK');
    const previous = old.get(path), current = next.get(path);
    const content = (file: TreeFile) => git(state.repository, 'cat-file', 'blob', file.object);
    if (previous && current) throw Error('LOCK_OVERWRITE');
    if (current) {
      if (content(current) !== actor + '\n') throw Error('LOCK_OWNER');
      acquired.push(task);
    } else {
      if (!previous || content(previous) !== actor + '\n') throw Error('LOCK_OWNER');
      released.push(task);
    }
  }
  return { paths, acquired, released };
}

export async function runHook(stage: string) {
  const statePath = process.env.ANYSWARM_GIT_STATE;
  const actor = process.env.ANYSWARM_GIT_ACTOR ?? '';
  const request = process.env.ANYSWARM_GIT_REQUEST ?? '';
  if (!statePath) throw Error('UNSCOPED');
  const load = () => JSON.parse(readFileSync(statePath, 'utf8')) as HookState;
  let input = '';
  for await (const part of process.stdin) { input += part; if (input.length > 1024 * 1024) throw Error('OVERSIZED_UPDATE'); }
  const updates = input.trim().split('\n').filter(Boolean).map(line => line.split(' '));
  if (stage !== 'pre' && process.argv[3] !== 'prepared') return;
  const state = load();
  if (stage !== 'pre') {
    if (state.sealed || process.env.ANYSWARM_GIT_ADMIN !== '1' && !state.actors.includes(actor)) throw Error('REVOKED_OR_SEALED');
    return;
  }
  let details: { paths?: string[]; acquired?: string[]; released?: string[] } = {};
  const [before, after, ref] = updates[0] ?? [];
  let accepted = false, reason = '';
  try {
    if (updates.length !== 1) throw Error('INVALID_REF');
    details = candidate(state, actor, before, after, ref);
    accepted = true;
  } catch (error) {
    const allowed = new Set(['SEALED', 'REVOKED', 'INVALID_REF', 'STALE_HEAD', 'NON_FAST_FORWARD', 'PROTECTED_PATH', 'INVALID_TREE', 'OVERSIZED_TREE', 'INVALID_LOCK', 'LOCK_OVERWRITE', 'LOCK_OWNER']);
    reason = error instanceof Error && allowed.has(error.message) ? error.message : 'HOOK_FAILURE';
  }
  appendFileSync(state.events, JSON.stringify({ request, actor, before, after, accepted, reason, ...details }) + '\n', { mode: 0o600 });
  if (!accepted) throw Error(reason);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await runHook(process.argv[2]); }
  catch { process.stderr.write('Push rejected by team policy\n'); process.exitCode = 1; }
}
