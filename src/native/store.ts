import { createHmac, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { runPattern } from './validate.js';

export function privateDir(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077))
    throw new Error('Swarm state requires an owner-only directory');
  return path;
}

export function runsDir() {
  return privateDir(join(homedir(), '.anyswarm', 'native'));
}

export function paths(run: string) {
  if (!runPattern.test(run)) throw new Error('Invalid run ID');
  const dir = join(runsDir(), run);
  return { dir, endpoint: join(dir, 'endpoint.json'), state: join(dir, 'state.json') };
}

// Authenticate the controller before disclosing any project input on a reused port.
// Each connection admits only one request.
export function proof(secret: string, challenge: string) {
  return createHmac('sha256', secret).update(challenge).digest('hex');
}

export function persist(path: string, content: string) {
  const temporary = path + '.' + randomUUID();
  writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' });
  renameSync(temporary, path);
}

export function readState(run: string) {
  const { state } = paths(run);
  return JSON.parse(readFileSync(state, 'utf8'));
}
