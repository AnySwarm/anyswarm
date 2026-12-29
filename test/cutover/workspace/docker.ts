import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { dockerEnvironment } from '@anyswarm/core/sessions';
import { probe } from './probe.js';
import { faults, verifyFault } from './faults.js';

const image = process.env.ENVIRONMENT_PROBE_IMAGE!;
assert.ok(image, 'Set ENVIRONMENT_PROBE_IMAGE to a local image with the updated relay');
const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8', timeout: 30000 }).trim();
const digest = (v: string) => createHash('sha256').update(v).digest('hex').slice(0, 24);
// A failing assertion must not strand an owned container. Leave the registry
// intact if discovery or removal cannot establish exact ownership.
async function drain(base: string, root: string, managedRoot: string) {
  const { provider } = dockerEnvironment({ root, managedRoot, image });
  const rows = JSON.parse(readFileSync(join(root, 'environment.json'), 'utf8')).rows;
  let confirmed = true;
  for (const row of rows) {
    const found = await provider.find(row.agent, { requestId: row.allocation });
    if (found === 'unknown' || found.length > 1) {
      confirmed = false;
      continue;
    }
    if (found.length && (await provider.release(found[0], { requestId: randomUUID() })) !== 'released')
      confirmed = false;
    if (docker('ps', '-aq', '--filter', 'label=anyswarm.environment=' + row.identity)) confirmed = false;
  }
  assert.ok(confirmed, 'unresolved fixture ownership, registry retained');
  assert.equal(
    docker(
      'network',
      'ls',
      '-q',
      '--filter',
      'label=anyswarm.environment.network=anyswarm-env-' + digest(root),
    ),
    '',
  );
  rmSync(base, { recursive: true, force: true });
}
for (const step of ['exchange' as const, ...faults])
  test('Docker ' + step, { timeout: 240000 }, async t => {
    const base = mkdtempSync(join(tmpdir(), 'live-docker-'));
    const root = join(base, 'registry'),
      managedRoot = join(base, 'managed');
    const network = 'anyswarm-env-' + digest(root);
    const environment = dockerEnvironment({ root, managedRoot, image });
    t.after(() => drain(base, root, managedRoot));
    assert.ok(environment.provider.allocateInWorkspace);
    const history: number[] = [];
    const seen = new Set<string>();
    const driver = {
      environment,
      node: '/usr/bin/node',
      async inventory(count: number) {
        const rows = JSON.parse(readFileSync(join(root, 'environment.json'), 'utf8')).rows;
        assert.equal(rows.filter((r: { state: string }) => r.state !== 'released').length, count);
        const ids = docker('ps', '-aq', '--no-trunc', '--filter', 'network=' + network)
          .split('\n')
          .filter(Boolean);
        assert.equal(ids.length, count);
        for (const id of ids) {
          seen.add(id);
          const [info] = JSON.parse(docker('inspect', id));
          assert.equal(info.Id, id);
          assert.ok(info.State.Running);
          assert.ok(info.HostConfig.ReadonlyRootfs);
          const [mount] = info.Mounts;
          assert.equal(info.Mounts.length, 1);
          assert.equal(mount.Source, join(managedRoot, readdirSync(managedRoot)[0], 'data'));
          assert.equal(mount.Destination, '/project');
          assert.equal(mount.Type, 'bind');
          assert.equal(mount.RW, true);
        }
        if (!count) assert.equal(docker('network', 'ls', '--filter', 'name=^' + network + '$', '-q'), '');
        history.push(count);
      },
    };
    if (step === 'exchange') {
      const result = await probe(driver, managedRoot);
      assert.equal(result.allocations, 4);
    } else await verifyFault(driver, managedRoot, step);
    for (const row of JSON.parse(readFileSync(join(root, 'environment.json'), 'utf8')).rows) {
      assert.equal(docker('ps', '-aq', '--filter', 'label=anyswarm.environment=' + row.identity), '');
      if (row.resource) seen.add(row.resource.id);
    }
    console.log(
      JSON.stringify({
        step,
        history,
        containers: [...seen],
        mount: step === 'exchange' ? 'verified-rw-bind' : undefined,
        networks: 0,
      }),
    );
  });

// Corrupt the actual create request at the Docker CLI boundary. Inspect, find,
// startup and removal always talk to the real daemon. The independent fixture
// label authorizes teardown even when the Runtime must refuse ownership.
import { chmodSync, mkdirSync, writeFileSync, renameSync, existsSync, rmdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { prepareWorkspace } from '@anyswarm/core/sessions';

const actor = { kind: 'agent', run: 'check', id: 'one', generation: 1 } as const;
const request = { requestId: 'allocate' };
for (const fault of [
  'source',
  'target',
  'readonly',
  'fallback',
  'owner',
  'extra',
  'version',
  'create',
  'start',
  'reply',
]) {
  test('real Docker admission / ' + fault, { timeout: 60000 }, async () => {
    const base = mkdtempSync(join(tmpdir(), 'mount-'));
    const root = join(base, 'leases'),
      managedRoot = join(base, 'store');
    const project = await prepareWorkspace({ kind: 'managed', root: managedRoot });
    const wrong = join(base, 'other'),
      binary = join(base, 'docker'),
      barrier = join(base, 'barrier');
    const label = 'workspace.fixture=' + randomUUID();
    const network = 'anyswarm-env-' + digest(root);
    mkdirSync(wrong);
    writeFileSync(join(wrong, 'keep'), 'unchanged');
    writeFileSync(
      binary,
      `#!/usr/bin/python3
import os,sys,subprocess,time
args=sys.argv[1:]
fault=${JSON.stringify(fault)}
if 'create' in args and '--mount' in args:
 i=args.index('--mount')
 args[i:i]=['--label',${JSON.stringify(label)}]
 i=args.index('--mount')
 if fault=='source': args[i+1]=args[i+1].replace(${JSON.stringify(project.directory)},${JSON.stringify(wrong)})
 if fault=='target': args[i+1]=args[i+1].replace('/project','/other')
 if fault=='readonly': args[i+1]+=',readonly'
 if fault=='fallback': del args[i:i+2]
 if fault=='extra': args[i:i]=['--mount','type=bind,source='+${JSON.stringify(wrong)}+',target=/other']
 if fault=='owner': args=[('anyswarm.environment=other' if v.startswith('anyswarm.environment=') else v) for v in args]
 if fault=='version': args.remove(next(v for v in args if v.startswith('ANYSWARM_PROJECT_ID='))); del args[args.index('--env')]
 if fault in ('create','reply'):
  out=subprocess.check_output(['/usr/bin/docker']+args)
  if fault=='reply': sys.exit(1)
  open(${JSON.stringify(barrier)},'w').close()
  time.sleep(.4)
  sys.stdout.buffer.write(out)
  sys.exit(0)
if 'start' in args and fault=='start':
 subprocess.check_call(['/usr/bin/docker']+args)
 open(${JSON.stringify(barrier)},'w').close()
 time.sleep(.4)
 sys.exit(0)
os.execv('/usr/bin/docker',['docker']+args)
`,
      { mode: 0o700 },
    );
    const env = dockerEnvironment({ root, managedRoot, image, docker: binary, startupMs: 3000 });
    const abort = new AbortController();
    const cancel = ['create', 'start'].includes(fault);
    const recoverable = cancel || ['reply', 'version'].includes(fault);
    try {
      const rejected = assert.rejects(
        env.provider.allocateInWorkspace!(actor, request, abort.signal, project),
      );
      if (cancel) {
        const end = Date.now() + 10000;
        while (!existsSync(barrier) && Date.now() < end) await pause(20);
        abort.abort();
        assert.ok(existsSync(barrier));
      }
      await rejected;
      const found = await env.provider.find(actor, request);
      if (recoverable) {
        assert.ok(found !== 'unknown' && found.length === 1);
        assert.equal(await env.provider.release(found[0], request), 'released');
      } else {
        assert.equal(found, 'unknown');
        const id = docker('ps', '-aq', '--filter', 'label=' + label);
        assert.ok(id);
        assert.equal(docker('inspect', '--format', '{{.State.Status}}', id), 'created');
      }
      assert.equal(readFileSync(join(wrong, 'keep'), 'utf8'), 'unchanged');
    } finally {
      const ids = docker('ps', '-aq', '--filter', 'label=' + label);
      if (ids) docker('rm', '-f', ...ids.split('\n'));
      if (docker('network', 'ls', '-q', '--filter', 'label=anyswarm.environment.network=' + network))
        docker('network', 'rm', network);
      assert.equal(docker('ps', '-aq', '--filter', 'label=' + label), '');
      rmSync(base, { recursive: true, force: true });
    }
  });
}

test('shared opt-in, access, stale directory, generation and rediscovery', { timeout: 60000 }, async t => {
  const base = mkdtempSync(join(tmpdir(), 'access-'));
  const root = join(base, 'leases'),
    managedRoot = join(base, 'store');
  const options = { root, managedRoot, image };
  const project = await prepareWorkspace({ kind: 'managed', root: managedRoot });
  const second = await prepareWorkspace({ kind: 'managed', root: managedRoot });
  const env = dockerEnvironment(options);
  t.after(() => drain(base, root, managedRoot));
  const allocate = (p: typeof project) =>
    env.provider.allocateInWorkspace!(actor, request, AbortSignal.timeout(20000), p);
  assert.equal(
    dockerEnvironment({ root: join(base, 'private'), image }).provider.allocateInWorkspace,
    undefined,
  );
  await assert.rejects(allocate(await prepareWorkspace({ kind: 'borrowed', directory: project.directory })));
  chmodSync(project.directory, 0o500);
  await assert.rejects(allocate(project));
  chmodSync(project.directory, 0o700);
  const lease = await allocate(project);
  await assert.rejects(allocate(second));
  const replacement = dockerEnvironment(options);
  assert.deepEqual(await replacement.provider.find(actor, request), [lease]);
  assert.equal(await replacement.provider.release({ ...lease, generation: 2 }, request), 'unknown');
  renameSync(project.directory, project.directory + '-old');
  try {
    mkdirSync(project.directory);
    assert.equal(await replacement.provider.find(actor, request), 'unknown');
    assert.equal(await replacement.provider.release(lease, request), 'unknown');
  } finally {
    if (existsSync(project.directory)) rmdirSync(project.directory);
    renameSync(project.directory + '-old', project.directory);
  }
  assert.equal(await replacement.provider.release(lease, request), 'released');
  assert.deepEqual(await replacement.provider.find(actor, request), []);
});

test('a shared client refuses a remote context, Git administration and a foreign managed root', async t => {
  const base = mkdtempSync(join(tmpdir(), 'scope-'));
  const root = join(base, 'registry'),
    managedRoot = join(base, 'projects');
  const options = { root, managedRoot, image };
  const old = process.env.DOCKER_HOST;
  try {
    process.env.DOCKER_HOST = 'tcp://example.invalid:2375';
    assert.throws(() => dockerEnvironment(options), { code: 'DENIED' });
  } finally {
    if (old === undefined) delete process.env.DOCKER_HOST;
    else process.env.DOCKER_HOST = old;
  }
  const env = dockerEnvironment(options);
  t.after(() => drain(base, root, managedRoot));
  for (const directory of [join(base, 'foreign'), managedRoot]) {
    const project = await prepareWorkspace({ kind: 'managed', root: directory });
    if (directory === managedRoot) mkdirSync(join(project.directory, '.git'));
    await assert.rejects(
      env.provider.allocateInWorkspace!(actor, request, AbortSignal.timeout(5000), project),
      { code: 'DENIED' },
    );
    assert.deepEqual(await env.provider.find(actor, request), []);
  }
});

test('a missing relay image is rejected before network or lease creation', async t => {
  const base = mkdtempSync(join(tmpdir(), 'absent-image-'));
  const root = join(base, 'leases'),
    managedRoot = join(base, 'projects');
  const project = await prepareWorkspace({ kind: 'managed', root: managedRoot });
  const environment = dockerEnvironment({ root, managedRoot, image: 'missing-' + randomUUID() + ':local' });
  t.after(() => {
    assert.equal(
      docker(
        'network',
        'ls',
        '-q',
        '--filter',
        'label=anyswarm.environment.network=anyswarm-env-' + digest(root),
      ),
      '',
    );
    rmSync(base, { recursive: true, force: true });
  });
  await assert.rejects(
    environment.provider.allocateInWorkspace!(actor, request, AbortSignal.timeout(5000), project),
    { code: 'UNAVAILABLE' },
  );
  assert.deepEqual(await environment.provider.find(actor, request), []);
});
