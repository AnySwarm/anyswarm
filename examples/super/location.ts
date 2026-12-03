import { DatabaseSync } from 'node:sqlite';
import { constants, lstatSync, openSync, closeSync, readFileSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { digest } from './inbox.js';
import type { PersonalSettings } from './config.js';

export function stateDirectory(cwd: string) {
  const root = process.env.ANYSWARM_SUPER_STATE_DIR ??
    join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'anyswarm', 'personal', digest(resolve(cwd)).slice(0, 20));
  if (!isAbsolute(root)) throw new Error('ANYSWARM_SUPER_STATE_DIR must be an absolute path.');
  if (Buffer.byteLength(join(root, 'rpc')) >= 104) {
    throw new Error('Set ANYSWARM_SUPER_STATE_DIR to a shorter absolute directory for the local socket.');
  }
  return root;
}

export function privateDirectory(root: string) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const stat = lstatSync(root);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) {
    throw new Error('Personal state must be a private directory owned by the current user (chmod 700).');
  }
  const parent = statSync(dirname(root));
  if (!parent.isDirectory() || ((parent.mode & 0o022) !== 0 && (parent.mode & 0o1000) === 0)) {
    throw new Error('Personal state needs a private or sticky parent directory.');
  }
}
export function loadSettings(root: string): PersonalSettings {
  try {
    const fd = openSync(join(root, 'settings.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
    try { return JSON.parse(readFileSync(fd, 'utf8')); }
    finally { closeSync(fd); }
  } catch {
    throw new Error('Run /setup in Personal or anyswarm -u super --cmd "/setup --repo owner/repo".');
  }
}

// Keep ownership in a separate rollback-journal database so Inbox readers and writes remain independent.
export function lockPersonalState(root: string) {
  const path = join(root, 'daemon.lock.sqlite');
  try { closeSync(openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL, 0o600)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  if (!lstatSync(path).isFile()) throw new Error('Personal state lock must be an owner-only regular file.');
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode === 5) throw new Error('Another Personal process owns this state directory. Stop it before replacing the settings or starting another Run.');
    throw error;
  }
  return () => db.close();
}
