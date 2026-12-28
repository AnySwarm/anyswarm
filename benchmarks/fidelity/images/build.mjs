#!/usr/bin/env node
// BuildKit receives the single reviewed archive as a bind input. Only the
// single Agensh Session command is added. The package's examples are not copied.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [archive, worker, prefix, output] = process.argv.slice(2);
if (
  !output ||
  ![worker, prefix].every((t) => /^[a-z0-9][a-z0-9._/-]*(:[A-Za-z0-9_.-]+)?$/.test(t)) ||
  prefix.includes(':')
)
  throw Error('Usage: build.mjs <archive.tgz> <worker:tag> <local-prefix> <new.json>');
function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}
const inspect = (name) => JSON.parse(docker('image', 'inspect', name))[0];
const hash = createHash('sha256').update(readFileSync(archive)).digest('hex');
const base = inspect(worker);
if (base.Config.Labels['org.anyswarm.archive.sha256'] !== hash) throw Error('Worker and archive disagree');
const pi = 'anyswarm-fidelity-legion-pi:1.5.0';
const piImage = inspect(pi);
const catalog = JSON.parse(
  execFileSync(
    'python3',
    [
      '-I',
      '-B',
      '-c',
      'import sys,json;sys.path.insert(0,sys.argv[1]);from catalog import TASKS;print(json.dumps(TASKS))',
      fileURLToPath(new URL('../../expressiveness/evaluation/', import.meta.url)),
    ],
    { encoding: 'utf8' },
  ),
);

const tasks = [];
for (const target of ['legion-source', 'legion', 'agensh']) {
  const spec = catalog[target === 'agensh' ? 'pandoc' : 'pastel'];
  const source = target === 'legion-source';
  const tag = prefix + '-' + target + ':local';
  const dir = mkdtempSync(join(tmpdir(), 'anyswarm-task-'));
  try {
    const clean = spec.image + '@' + spec.digest;
    const lines = ['FROM ' + clean + ' AS cleanroom'];
    if (source) {
      // Separate neutral image. Never install a candidate or a checker here.
      lines.push(
        'FROM ' + pi,
        'RUN apt-get update && apt-get install -y --no-install-recommends python3-venv make gcc g++ ripgrep && rm -r /var/lib/apt/lists/*',
      );
    } else {
      if (target === 'legion') lines.push('FROM ' + pi + ' AS native');
      lines.push('FROM ' + worker);
      if (target === 'legion') lines.push('COPY --from=native /opt/fidelity-pi /opt/pi');
      else {
        const module = 'examples/swarm-program/expressiveness/reference/agensh/native-worker.js';
        copyFileSync(archive, join(dir, 'package.tgz'));
        lines.push(
          'RUN --mount=type=bind,source=package.tgz,target=/tmp/pkg,readonly mkdir /opt/anyswarm/fidelity && ' +
            'tar -xOf /tmp/pkg package/dist/' +
            module +
            ' > /opt/anyswarm/fidelity/agensh-worker.js && ' +
            'test -s /opt/anyswarm/fidelity/agensh-worker.js && chmod 0444 /opt/anyswarm/fidelity/agensh-worker.js',
        );
      }
    }
    lines.push(
      'COPY --from=cleanroom --chmod=0111 /workspace/executable /opt/programbench/executable',
      ...spec.docs.map(
        (file) =>
          'COPY --from=cleanroom /workspace/' + file + ' /opt/programbench/' + file + (file === 'doc' ? '/' : ''),
      ),
      'RUN chown -R root:root /opt/programbench && chmod -R a-w /opt/programbench && chmod 0555 /opt/programbench',
      'LABEL org.anyswarm.reference.task=' + JSON.stringify(spec.instance),
      'LABEL org.anyswarm.reference.image=' + JSON.stringify(spec.digest),
    );
    if (target === 'agensh')
      lines.push('RUN ln -s /opt/programbench /opt/pbench && test -x /opt/pbench/executable');
    if (source)
      lines.push(
        'RUN groupadd --gid 1000 peer && useradd -m -u 1000 -g 1000 -s /bin/bash peer && ' +
          'chown peer:peer /workspace && cp -a /opt/programbench/. /workspace/ && chown peer:peer /workspace && chmod 0755 /workspace && ' +
          'test "$(stat -c %a /workspace/executable)" = 111',
        'ENV HOME=/home/peer',
        'WORKDIR /workspace',
        'USER peer',
      );
    writeFileSync(join(dir, 'Dockerfile'), lines.join('\n') + '\n');
    execFileSync('docker', ['build', '-t', tag, dir], { stdio: 'inherit' });
    const deployed = inspect(tag);
    if (!source && deployed.Config.Labels['org.anyswarm.archive.sha256'] !== hash)
      throw Error('Worker changed during build');
    if (source && deployed.Config.Labels?.['org.anyswarm.archive.sha256'])
      throw Error('Reference contains a candidate');
    const probe = docker(
      'run',
      '--rm',
      '--pull=never',
      '--network=none',
      '--user=1000:1000',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--read-only',
      '--tmpfs=/tmp:rw,nosuid,nodev,size=64m',
      '--entrypoint=/bin/sh',
      deployed.Id,
      '-ec',
      'test -x /opt/programbench/executable && test ! -r /opt/programbench/executable && ' +
        'test ! -w /opt/programbench/executable && test -r /opt/programbench/README.md && ' +
        'test ! -e /opt/programbench/.git && test ! -e /opt/anyswarm/dist/examples && ' +
        'test ! -e /opt/anyswarm/benchmarks && command -v git && command -v cc && ' +
        '/opt/programbench/executable --version | head -1',
    );
    tasks.push({
      target,
      tag,
      identity: deployed.Id,
      task: spec.instance,
      reference: spec.digest,
      probe,
      worker: source ? null : base.Id,
      archive: source ? null : hash,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const result = { tasks, pi: piImage.Id };
writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify(result));
