#!/usr/bin/env node
// Copy only the execute-only task reference and explicitly allowed documents.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [worker, prefix, output] = process.argv.slice(2);
if (!worker || !prefix || !output || !/^[a-z0-9][a-z0-9._/-]*$/.test(prefix))
  throw Error('Usage: node build-layers.mjs <worker-image> <local-tag-prefix> <output.json>');
const run = (command, args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const base = run('docker', ['image', 'inspect', worker, '--format', '{{.Id}}']);
const tasks = JSON.parse(run('python3', ['-I', '-c',
  'import sys,json;sys.path.insert(0,sys.argv[1]);from catalog import TASKS;print(json.dumps(TASKS))',
  fileURLToPath(new URL('.', import.meta.url)),
]));
const images = [];
for (const [task, spec] of Object.entries(tasks)) {
  const temporary = mkdtempSync(join(tmpdir(), 'anyswarm-task-layer-'));
  const tag = prefix + '-' + task + ':local';
  try {
    const lines = ['ARG WORKER_IMAGE=' + worker, 'FROM ' + spec.image + '@' + spec.digest + ' AS reference',
      'FROM \u0024{WORKER_IMAGE}',
      'COPY --from=reference --chmod=0111 /workspace/executable /opt/programbench/executable',
      ...spec.docs.map(path => 'COPY --from=reference /workspace/' + path + (path === 'doc' ? '/' : '') + ' /opt/programbench/' + path + (path === 'doc' ? '/' : '')),
      'RUN chown -R root:root /opt/programbench && chmod -R a-w /opt/programbench',
      'LABEL org.anyswarm.reference.task=' + JSON.stringify(spec.instance),
      'LABEL org.anyswarm.reference.image=' + JSON.stringify(spec.digest),
    ];
    writeFileSync(join(temporary, 'Dockerfile'), lines.join('\n') + '\n');
    execFileSync('docker', ['build', '--network=none', '--build-arg', 'WORKER_IMAGE=' + worker,
      '--tag', tag, temporary], { stdio: 'inherit' });
    const image = run('docker', ['image', 'inspect', tag, '--format', '{{.Id}}']);
    const result = run('docker', ['run', '--rm', '--pull=never', '--network=none', '--user=1000:1000',
      '--cap-drop=ALL', '--security-opt=no-new-privileges', '--read-only', '--tmpfs=/tmp:rw,nosuid,nodev,size=64m',
      '-e', 'HOME=/tmp/anyswarm-layer-probe', '--entrypoint=/bin/sh', image, '-c',
      'test \"$(id -u)\" = 1000 && mkdir -p \"$HOME\" && touch \"$HOME/ok\" && test -x /usr/bin/python3 && command -v cc && command -v git && test -x /opt/programbench/executable && test ! -r /opt/programbench/executable && test ! -w /opt/programbench/executable && test -r /opt/programbench/README.md && test ! -e /opt/programbench/.git && test ! -e /opt/anyswarm/examples && test ! -e /opt/anyswarm/dist/test && test ! -e /opt/anyswarm/dist/examples && test ! -e /opt/anyswarm/test && test ! -e /opt/anyswarm/benchmarks && test ! -e /opt/anyswarm/experiments && node --version && python3 --version && /opt/programbench/executable --version | head -1']);
    images.push({ task, instance: spec.instance, workerImage: base, referenceImage: spec.digest,
      referenceSource: spec.source, referenceExecutableSha256: spec.reference_hashes[0], image, tag, referenceVersion: result.split("\n").at(-1), runtimeEvidence: result.split("\n").slice(0, -1), user: 1000, homeWritable: true, executeOnly: true,
      permittedDocs: spec.docs });
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}
const report = { kind: 'task-worker-images', workerImage: base, tasks: images };
writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify(report));
