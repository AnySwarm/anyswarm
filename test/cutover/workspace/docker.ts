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
async function drain(base: string, root: string, managedRoot: string, binary?: string) {
  const { provider } = dockerEnvironment({ root, managedRoot, image, docker: binary });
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

import { startSwarm, type Member } from '@anyswarm/core';
import { sessionProfile } from '@anyswarm/core/sessions';

for (const fault of ['exit', 'network'])
  test('Host reclaims managed Docker after ' + fault, { timeout: 90000 }, async t => {
    const base = mkdtempSync(join(tmpdir(), 'host-docker-'));
    const root = join(base, 'registry'),
      managedRoot = join(base, 'managed');
    const project = await prepareWorkspace({ kind: 'managed', root: managedRoot });
    const network = 'unavailable-' + randomUUID();
    const created = join(base, 'issued');
    const binary = join(base, 'docker');
    writeFileSync(
      binary,
      `#!/bin/sh
for arg;do if test "$arg" = create; then touch "${created}";fi;done
exec /usr/bin/docker "$@"
`,
      { mode: 0o700 },
    );
    const opts = { root, managedRoot, image, docker: binary, ...(fault === 'network' ? { network } : {}) };
    const environment = dockerEnvironment(opts);
    const rows = () => JSON.parse(readFileSync(join(root, 'environment.json'), 'utf8')).rows;
    const marker = join(project.directory, 'marker');
    writeFileSync(marker, 'initial');
    const worker = sessionProfile({
      environment,
      workspaces: { project },
      settings: {
        backend: 'probe',
        apiKey: 'unused',
        model: 'test',
        baseUrl: 'http://localhost',
        effort: 'low',
        workspace: 'writable',
      },
      command: {
        command: '/usr/bin/node',
        args: [
          '-e',
          `
      require('readline').createInterface({input:process.stdin}).once('line',line=>{
        process.stdin.destroy();
        console.log(JSON.stringify({type:'session',backend:'probe',sessionId:'one',resumed:false}));
        require('fs').appendFileSync('marker','/peer');
        console.log(JSON.stringify({type:'final',text:'done'}));
      });
    `,
        ],
      },
    });
    const spec = { profile: 'worker', workspace: 'project', name: 'a' };
    const options = { profiles: { worker }, timeout: '45s' as const, cleanupMs: 15000, maxCleaning: 1 };
    let exited!: Member, peer!: Member;
    let ownNetwork = false;
    t.after(async () => {
      const fresh = dockerEnvironment(opts);
      for (const row of rows()) {
        const found = await fresh.provider.find(row.agent, { requestId: row.allocation });
        assert.ok(found !== 'unknown' && found.length <= 1);
        for (const lease of found) assert.equal(await fresh.provider.release(lease, request), 'released');
        assert.equal(docker('ps', '-aq', '--filter', 'label=anyswarm.environment=' + row.identity), '');
      }
      if (ownNetwork) docker('network', 'rm', network);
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
    const run = await startSwarm(options, {
      name: 'fault',
      async setup(s) {
        exited = await s.spawn(spec);
        peer = await s.spawn({ ...spec, name: 'b' });
      },
      async onEvent(s, e) {
        if (e.kind === 'open') {
          const id = rows().find((r: { agent: Member }) => r.agent.id === exited.id).resource.id;
          docker('kill', id);
          assert.equal(docker('inspect', '--format', '{{.State.Status}}', id), 'exited');
          await s.stop(exited);
          await s.input(peer, 'continue');
        }
        if (e.kind === 'settled') await s.finish('done');
      },
    });
    const report = await run.result();
    const retry = await run.reconcile();
    const again = await run.reconcile();
    t.diagnostic(
      JSON.stringify({
        fault,
        status: [report.resources, retry.resources, again.resources],
        outcome: report.outcome,
        created: existsSync(created),
      }),
    );
    assert.equal(existsSync(created), fault === 'exit');
    assert.equal(again.resources, 'released');
    assert.equal(report.outcome, fault === 'exit' ? 'completed' : 'failed');
    assert.ok(rows().every((r: { state: string }) => r.state === 'released'));
    assert.equal(existsSync(join(managedRoot, project.id, 'writer')), false);
    if (fault === 'network') {
      docker('network', 'create', '--internal', network);
      ownNetwork = true;
    }
    const next = await startSwarm({ ...options, until: 'initial-turns' }, async s => {
      await s.spawn({ ...spec, prompt: 'successor' });
    });
    const result = await next.result();
    assert.equal(result.outcome, 'completed');
    assert.equal(result.resources, 'released');
    assert.equal(readFileSync(marker, 'utf8'), fault === 'exit' ? 'initial/peer/peer' : 'initial/peer');
  });

test(
  'a paused member and a restart after stop cannot authorize stale removal',
  { timeout: 60000 },
  async t => {
    const base = mkdtempSync(join(tmpdir(), 'exit-recheck-'));
    const root = join(base, 'leases'),
      managedRoot = join(base, 'projects');
    const project = await prepareWorkspace({ kind: 'managed', root: managedRoot });
    const env = dockerEnvironment({ root, managedRoot, image });
    t.after(() => drain(base, root, managedRoot));
    const lease = await env.provider.allocateInWorkspace!(
      actor,
      request,
      AbortSignal.timeout(30000),
      project,
    );
    const id = docker(
      'ps',
      '-q',
      '--no-trunc',
      '--filter',
      'label=anyswarm.environment=' + lease.resourceKey,
    );
    assert.ok(id);
    docker('pause', id);
    try {
      assert.equal(await env.stop(lease), 'unknown');
      assert.equal(await env.provider.find(actor, request), 'unknown');
    } finally {
      docker('unpause', id);
    }
    docker('kill', id);
    assert.equal(await env.stop(lease), 'stopped');
    docker('start', id);
    try {
      assert.equal(await env.provider.release(lease, request), 'unknown');
      assert.equal(docker('inspect', '--format', '{{.State.Running}}', id), 'true');
    } finally {
      docker('kill', id);
    }
    assert.equal(await env.provider.release(lease, request), 'released');
  },
);

test('a late release confirms an already removed shared bridge', { timeout: 60000 }, async t => {
  const base = mkdtempSync(join(tmpdir(), 'bridge-release-'));
  const root = join(base, 'leases'),
    managedRoot = join(base, 'projects');
  const project = await prepareWorkspace({ kind: 'managed', root: managedRoot });
  const binary = join(base, 'docker');
  const fault = join(base, 'inspect-error');
  writeFileSync(
    binary,
    `#!/bin/sh
if test -e "${fault}" && test "$3 $4" = "network inspect"; then
  echo 'dial unix: no such file or directory' >&2
  exit 1
fi
exec /usr/bin/docker "$@"
`,
    { mode: 0o700 },
  );
  const env = dockerEnvironment({ root, managedRoot, image, docker: binary });
  t.after(() => {
    rmSync(fault, { force: true });
    return drain(base, root, managedRoot, binary);
  });
  const allocate = (id: string) =>
    env.provider.allocateInWorkspace!(
      { ...actor, id },
      { requestId: id },
      AbortSignal.timeout(30000),
      project,
    );
  const first = await allocate('first');
  const late = await allocate('late');
  const network = 'anyswarm-env-' + digest(root);
  // Force the ordering where both containers are gone and the first release
  // has already removed the bridge before the second release inspects it.
  const id = docker('ps', '-q', '--no-trunc', '--filter', 'label=anyswarm.environment=' + late.resourceKey);
  assert.match(id, /^[a-f0-9]{64}$/);
  docker('rm', '--force', id);
  assert.equal(await env.provider.release(first, request), 'released');
  assert.equal(docker('network', 'ls', '--filter', 'name=^' + network + '$', '-q'), '');
  writeFileSync(fault, '');
  assert.equal(await env.provider.release(late, request), 'unknown');
  rmSync(fault);
  assert.equal(await env.provider.release(late, request), 'released');
  assert.equal(await env.provider.release(late, request), 'released');
  assert.deepEqual(await env.provider.find({ ...actor, id: 'late' }, { requestId: 'late' }), []);
});
