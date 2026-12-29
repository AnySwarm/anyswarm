import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { availableParallelism } from 'node:os';
import { statSync, unlinkSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  localWorktree,
  dockerEnvironment,
  prepareWorkspace,
  type Workspace,
  type WorkspaceCost,
} from '@anyswarm/core/sessions';
import { WorkspaceCohort } from './workspace-cohort.js';
import {nativeProbe} from './workspace-native.js';
import { workload, revision } from './workspace-input.js';

const image = process.env.ENVIRONMENT_PROBE_IMAGE;
assert.ok(image, 'Set ENVIRONMENT_PROBE_IMAGE to the local relay image');
const [flag, value] = process.argv.slice(2);
const sizes = value?.split(',').map(Number);
assert.ok(
  flag === '--members' && sizes?.every(n => Number.isInteger(n) && n >= 1 && n <= 16),
  'Expected --members 1,4,16',
);
const parent = resolve(process.env.WORKSPACE_EVIDENCE ?? 'experiments/workspace');
mkdirSync(parent, { recursive: true, mode: 0o700 });
const base = mkdtempSync(join(parent, 'trial-'));
const seed = workload(base);
const count = () => ({ prepare: 0, seed: 0, seedBytes: 0, checkout: 0, treeWalk: 0 });
const limit = (name: string) => readFileSync('/sys/fs/cgroup/' + name, 'utf8').trim();
const run = (cmd: string, ...args: string[]) =>
  execFileSync(cmd, args, { encoding: 'utf8', timeout: 30000 }).trim();
const bytes = (path: string) => Number(run('du', '-s', '-B1', path).split(/\s/)[0]);
// Delayed allocation on ZFS can expose only one block for a just-written
// multi-MiB file. Wait outside timing windows for a later incompressible write
// on the same filesystem to acquire blocks before sampling the cohort.
async function waitForAccounting() {
  const marker = join(base, randomUUID());
  writeFileSync(marker, randomBytes(65536), { flag: 'wx' });
  const deadline = Date.now() + 20000;
  try {
    while (statSync(marker).blocks < 128) {
      assert.ok(Date.now() < deadline, 'physical allocation accounting not available');
      await pause(100);
    }
  } finally {
    unlinkSync(marker);
  }
}
await waitForAccounting();
const values: object[] = [];
const host = {
  parallelism: availableParallelism(),
  cpu: limit('cpu.max'),
  memory: limit('memory.max'),
  pids: limit('pids.max'),
};
console.log(JSON.stringify({ host, revision, files: seed.files.length, image, simultaneousLimit: 4 }));
const now = () => performance.now();
const command = `
const fs=require('fs'),r=require('readline').createInterface({input:process.stdin});
r.on('line',line=>{
 if(line==='go'){r.close();process.stdin.destroy();return}
 if(!fs.readFileSync('src/run/swarm.ts','utf8').includes('planSwarm'))process.exit(1);
 console.log('ready');
});`;
for (const n of sizes)
  for (const mode of ['private', 'borrowed', 'managed', 'docker']) {
    const root = join(base, mode + '-' + n);
    mkdirSync(root, { mode: 0o700 });
    const leases = join(root, 'leases'),
      managedRoot = join(root, 'data');
    const remote = mode === 'docker';
    const nativeBinary=remote?process.env.WORKSPACE_DOCKER_CODEX:process.env.WORKSPACE_NATIVE_CODEX;
    const worker=nativeBinary?nativeProbe(nativeBinary):command;
    let totals = count();
    const meter = (key: WorkspaceCost, amount: number) => {
      totals[key] += amount;
    };
    let project: Workspace | undefined;
    const environment: import('@anyswarm/core/sessions').ExecutionEnvironment = remote
      ? dockerEnvironment({ root: leases, image, managedRoot })
      : localWorktree({ root: leases, repository: seed.directory, revision, meter });
    const provider = environment.provider;
    const inventory = () => bytes(root) + bytes(seed.directory);
    await waitForAccounting();
    for (const trial of ['cold', 'warm']) {
      totals = count();
      const before = inventory(),
        start = now();
      if (!project && mode !== 'private')
        project = await prepareWorkspace(
          mode === 'borrowed'
            ? { kind: 'borrowed', directory: seed.directory, meter }
            : { kind: 'managed', root: managedRoot, seed, meter },
        );
      const prepared = { ...totals },
        prepMs = now() - start;
      let firstMs = Infinity,
        transportAcceptedMs = Infinity,
        cleanupMs = 0,
        peakBytes = 0,
        peak = 0,
        peakCommands = 0;
      const runId = randomUUID(),
        containers: string[] = [];
      for (let offset = 0; offset < n; offset += 4) {
        const cohort = Math.min(4, n - offset);
        const signal = AbortSignal.timeout(120000);
        const group = new WorkspaceCohort(provider, join(base, 'pending.json'), runId, offset, cohort);
        const barrier = Promise.withResolvers<void>();
        signal.addEventListener('abort', () => barrier.resolve(), { once: true });
        try {
          const live = await group.allocate(signal, project);
          peak = Math.max(peak, live.length);
          let ready = 0;
          const states = await Promise.all(
            live.map(lease =>
              environment
                .execute(
                  lease,
                  { command: remote ? '/usr/bin/node' : process.execPath, args: ['-e', worker] },
                  {
                    input: 'check',
                    signal,
                    async onLine(line) {
                      if(line==='project-ready'){firstMs=Math.min(firstMs,now()-start);return;}
                      assert.equal(line, 'ready');
                      transportAcceptedMs=Math.min(transportAcceptedMs,now()-start);
                      firstMs = Math.min(firstMs, now() - start);
                      if (++ready === cohort) barrier.resolve();
                      await barrier.promise;
                      return 'go';
                    },
                  },
                )
                .finally(() => {
                  if (ready < cohort) barrier.resolve();
                }),
            ),
          );
          assert.ok(states.every(state => state === 'settled') && ready === cohort);
          peakCommands = Math.max(peakCommands, ready);
          if (remote) {
            const found = live.map(l =>
              run(
                'docker',
                'ps',
                '-q',
                '--no-trunc',
                '--filter',
                'label=anyswarm.environment=' + l.resourceKey,
              ),
            );
            assert.equal(new Set(found).size, cohort);
            const mounts = JSON.parse(run('docker', 'inspect', ...found));
            for (const info of mounts) {
              assert.ok(
                info.State.Running &&
                  info.Mounts.length === 1 &&
                  info.Mounts[0].Source === project!.directory &&
                  info.Mounts[0].Destination === '/project' &&
                  info.Mounts[0].RW,
              );
            }
            containers.push(...found);
          }
          await waitForAccounting();
          peakBytes = Math.max(peakBytes, inventory() - before);
        } finally {
          barrier.resolve();
          const release = now();
          await group.drain();
          cleanupMs += now() - release;
        }
      }
      const extra = { ...totals };
      for (const key of Object.keys(extra) as WorkspaceCost[]) extra[key] -= prepared[key];
      if (project) assert.deepEqual(extra, count());
      assert.equal(totals.seed, trial === 'cold' && ['managed', 'docker'].includes(mode) ? 1 : 0);
      assert.equal(totals.checkout, project ? 0 : n);
      await waitForAccounting();
      const handoffStart=now();
      assert.ok(readFileSync(join(project?.directory??seed.directory,'src/run/swarm.ts'),'utf8').includes('planSwarm'));
      const handoffMs=now()-handoffStart;
      assert.deepEqual(JSON.parse(readFileSync(join(base,'pending.json'),'utf8')),[]);
      const result = {
        mode,
        n,
        trial,
        peak,
        peakCommands,
        staged: n > peak,
        prepMs: Math.round(prepMs),
        firstMs: Math.round(firstMs),
        scriptedTransportAcceptedMs:Math.round(transportAcceptedMs),
        nativeTurnAcceptedMs:nativeBinary?Math.round(transportAcceptedMs):null,
        nativeTurnAcceptance:nativeBinary?'actual Codex turn/start ACK with private loopback stub; protocol-only, zero inference':'unverified: cohort uses a scripted Environment transport, no native model client',
        controlLatencyMs:null,
        controlLatencyEvidence:process.env.SWARM_CONTROL_METRICS?JSON.parse(readFileSync(process.env.SWARM_CONTROL_METRICS,'utf8')):null,
        handoffMs:Math.round(handoffMs),
        cleanupVerified:true,
        hostPeakAllocatedBytes: peakBytes,
        storageScope:
          'Host input, Git metadata, leases and project only. Excludes Docker engine storage and container tmpfs.',
        cleanupMs: Math.round(cleanupMs),
        hostRetainedAllocatedBytes: inventory() - before,
        totals,
        extra,
        containers: containers.length,
      };
      values.push({ ...result, containerIds: containers });
      console.log(JSON.stringify(result));
      writeFileSync(join(base, 'trials.json'), JSON.stringify({ host, revision, image, values }));
    }
  }
