import { lstat, realpath, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { failure } from '../contracts/commands.js';
import type { SessionCommand } from '../contracts/session.js';

/** Both peers must enforce ordered writer admission and cancellation. */
export const relayVersion = 2;

export function requireValue(condition: unknown, code: 'INVALID' | 'CONFLICT' | 'DENIED' | 'FULL' | 'UNAVAILABLE' = 'INVALID'): asserts condition {
  if (!condition) throw failure(code);
}

export function validateCommand(command: SessionCommand) {
  requireValue(command && typeof command.command === 'string' && isAbsolute(command.command) && !command.command.includes('\0'));
  requireValue(!command.args || command.args.every(arg => typeof arg === 'string' && !arg.includes('\0')));
  requireValue(!command.env || Object.entries(command.env).every(([key, value]) => key.length > 0 && !/[=\0]/.test(key) && typeof value === 'string' && !value.includes('\0')));
}

export function safePath(path: string) {
  requireValue(typeof path === 'string' && path.length > 0 && !path.includes('\0') && !isAbsolute(path));
  requireValue(path.split(/[\\/]/).every(part => part !== '..' && part !== '' && part !== '.'));
  return path;
}

export async function boundedFile(project: string, path: string, maxBytes: number) {
  safePath(path);
  requireValue(Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= 16 * 1024 * 1024);
  const base = await realpath(project);
  let cursor = base;
  for (const component of path.split('/')) {
    cursor = join(cursor, component);
    requireValue(!(await lstat(cursor)).isSymbolicLink(), 'DENIED');
  }
  requireValue(relative(base, resolve(cursor)) !== '..' && !relative(base, resolve(cursor)).startsWith('../'), 'DENIED');
  // A FIFO can block in open() before the descriptor type can be checked.
  requireValue((await lstat(cursor)).isFile(), 'DENIED');
  const file = await open(cursor, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const first = await file.stat();
    requireValue(first.isFile() && first.nlink === 1, 'DENIED');
    requireValue(first.size <= maxBytes, 'FULL');
    const value = Buffer.alloc(first.size);
    let length = 0;
    while (length < value.byteLength) {
      const part = await file.read(value, length, value.byteLength - length, length);
      if (!part.bytesRead) break;
      length += part.bytesRead;
    }
    const last = await file.stat();
    requireValue(length === first.size && value.byteLength <= maxBytes && first.dev === last.dev && first.ino === last.ino && first.mtimeMs === last.mtimeMs && first.size === last.size, 'CONFLICT');
    return new Uint8Array(value);
  } finally { await file.close(); }
}
