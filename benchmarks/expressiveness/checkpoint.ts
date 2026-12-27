import { dirname, join } from 'node:path';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import type { Lease } from '@anyswarm/core/adapters';
import type { ExecutionEnvironment } from '@anyswarm/core/sessions';
import { commandLines } from './provision.js';
import { sha256 } from './route.js';

const maxBytes = 8 * 1024 * 1024;
const maxFiles = 4096;
const collect = `
import base64, json, os, stat
if not os.path.isdir('solution') or not os.path.isfile('solution/compile.sh'):
    raise SystemExit(0)
if os.path.islink('solution'):
    raise ValueError('linked root')
os.chdir('solution')
size = 0
count = 0
for root, dirs, files in os.walk('.'):
    dirs[:] = [d for d in dirs if d not in ('.git', '__pycache__')]
    if any(os.path.islink(os.path.join(root, name)) for name in dirs):
        raise ValueError('linked directory')
    for name in files:
        path = os.path.relpath(os.path.join(root, name))
        if path in ('executable', '.git'):
            continue
        st = os.lstat(path)
        count += 1
        size += st.st_size
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or count > 4096 or size > 8388608:
            raise ValueError('unsupported source')
        print(json.dumps([path, bool(st.st_mode & 0o111)]))
        with open(path, 'rb') as source:
            while chunk := source.read(49152):
                print(base64.b64encode(chunk).decode('ascii'))
        print('.')
`;

/** Digest the exact relative paths, executable bit and bytes. Never load candidate modules on the host. */
export async function sourceDigest(directory: string) {
  const files: [string, boolean, string][] = [];
  let size = 0;
  async function walk(relative: string): Promise<void> {
    const path = join(directory, relative);
    const stat = await lstat(path);
    if (stat.isDirectory()) {
      for (const name of (await readdir(path)).sort()) await walk(join(relative, name));
      return;
    }
    if (!stat.isFile() || stat.nlink !== 1 || files.length >= maxFiles || (size += stat.size) > maxBytes)
      throw Error('Unsupported candidate tree');
    files.push([relative, !!(stat.mode & 0o111), sha256(await readFile(path))]);
  }
  await walk('');
  return sha256(JSON.stringify(files));
}

/** Run only after the previous activation has stopped. The window is tested again after persistence. */
export async function checkpoint(
  env: ExecutionEnvironment, lease: Lease, root: string, remaining: () => number, signal: AbortSignal,
) {
  if (remaining() <= 0) return;
  const lines = await commandLines(env, lease, { command: '/usr/bin/python3', args: ['-I', '-B', '-c', collect] }, signal);
  if (!lines.length || remaining() <= 0) return;
  await mkdir(root, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(join(root, '.pending-'));
  try {
    for (let i = 0; i < lines.length; i++) {
      const [name, executable] = JSON.parse(lines[i]);
      if (typeof name !== 'string' || name.length > 1024 || typeof executable !== 'boolean' ||
        name.split('/').some(s => !s || s === '.' || s === '..' || s === '.git' || s.includes('\\')))
        throw Error('Invalid relative path');
      const chunks: Buffer[] = [];
      while (++i < lines.length && lines[i] !== '.') {
        const bytes = Buffer.from(lines[i], 'base64');
        if (bytes.toString('base64') !== lines[i]) throw Error('Invalid chunk');
        chunks.push(bytes);
      }
      if (lines[i] !== '.') throw Error('Incomplete snapshot');
      const file = join(temporary, name);
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file, Buffer.concat(chunks), { flag: 'wx', mode: executable ? 0o700 : 0o600 });
    }
    const digest = await sourceDigest(temporary);
    const destination = join(root, digest);
    try { await rename(temporary, destination); }
    catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code!) ||
          await sourceDigest(destination) !== digest) throw error;
    }
    if (remaining() > 0) return { digest, at: Date.now() };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
