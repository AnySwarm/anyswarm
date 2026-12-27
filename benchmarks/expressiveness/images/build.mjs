#!/usr/bin/env node
// Build only an explicitly named local image. Nothing is published.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [archive, tag, ...options] = process.argv.slice(2);
if (!archive || !tag || !/^[a-z0-9][a-z0-9._/-]*:[a-zA-Z0-9_.-]+$/.test(tag))
  throw Error('Usage: node build.mjs <candidate.tgz> <local-image:tag> [--freehand-source <checkout>] [--node-image <image>]');
let source;
let nodeImage = 'node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20';
let explicitNode = false;
for (let i = 0; i < options.length; i += 2) {
  if (!options[i + 1]) throw Error('Missing option value');
  if (options[i] === '--freehand-source' && !source) source = resolve(options[i + 1]);
  else if (options[i] === '--node-image' && !explicitNode) { nodeImage = options[i + 1]; explicitNode = true; }
  else throw Error('Unsupported or repeated option');
}
const revision = '67a968330f376e5b3791e2778caf27cd908c5781';
const temporary = mkdtempSync(join(tmpdir(), 'anyswarm-native-image-'));
const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' }).trim();
try {
  if (!source) {
    source = join(temporary, 'freehand');
    run('git', ['init', source]);
    run('git', ['fetch', '--depth=1', 'https://github.com/microsoft/FreeHand.git', revision], source);
    run('git', ['checkout', '--detach', 'FETCH_HEAD'], source);
  }
  if (run('git', ['rev-parse', 'HEAD'], source) !== revision) throw Error('FreeHand source revision mismatch');
  run('git', ['archive', '--format=tar', '--output', join(temporary, 'freehand.tar'), revision], source);
  const here = dirname(fileURLToPath(import.meta.url));
  copyFileSync(join(here, 'Dockerfile'), join(temporary, 'Dockerfile'));
  copyFileSync(resolve(archive), join(temporary, 'package.tgz'));
  const sha256 = createHash('sha256').update(readFileSync(resolve(archive))).digest('hex');
  const code = run('git', ['rev-parse', 'HEAD'], resolve(here, '../../..'));
  execFileSync('docker', ['build', '--tag', tag,
    '--build-arg', 'NODE_IMAGE=' + nodeImage, '--build-arg', 'SOURCE_REVISION=' + code,
    '--build-arg', 'ARCHIVE_SHA256=' + sha256, temporary], { stdio: 'inherit' });
  const image = run('docker', ['image', 'inspect', tag, '--format', '{{.Id}}']);
  console.log(JSON.stringify({ image, tag, source: code, archiveSha256: sha256, freehandRevision: revision }));
} finally { rmSync(temporary, { recursive: true, force: true }); }
