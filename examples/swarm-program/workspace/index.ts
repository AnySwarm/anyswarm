import { startSwarm, type Policy } from '@anyswarm/core';
import { dockerEnvironment, localWorktree, prepareWorkspace, sessionProfile } from '@anyswarm/core/sessions';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Every peer gets the same goal. The first peer to finish makes room for a fresh one. */
export function freeSwarm(goal: string): Policy {
  const peer = { profile: 'worker', workspace: 'project', prompt: goal };
  let finished = 0;
  return {
    name: 'shared-project',
    async setup(s) {
      await Promise.all(Array.from({ length: 4 }, (_, i) => s.spawn({ ...peer, name: 'peer-' + i })));
    },
    async onEvent(s, e) {
      if (e.kind !== 'settled') return;
      if (++finished === 1) {
        await s.stop(e.agent);
        await s.spawn({ ...peer, name: 'replacement' });
      }
      if (finished === 5) await s.finish({ finished });
    },
  };
}

export function deployment(root: string, image?: string) {
  const leases = join(root, 'leases');
  return image
    ? dockerEnvironment({ root: leases, managedRoot: join(root, 'projects'), image })
    : localWorktree({ root: leases });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, path, goal] = process.argv.slice(2);
  function required(key: string) {
    const value = process.env[key];
    if (!value) throw Error('Set ' + key);
    return value;
  }
  if (!['local', 'docker'].includes(mode) || !path || !goal)
    throw Error('Expected local|docker DATA_ROOT GOAL');
  const root = resolve(path);
  const project = await prepareWorkspace({
    kind: 'managed',
    root: join(root, 'projects'),
    id: process.env.PROJECT_ID,
  });
  console.log('Retained project ID', project.id);
  const image = mode === 'docker' ? required('ENVIRONMENT_PROBE_IMAGE') : undefined;
  const worker = sessionProfile({
    environment: deployment(root, image),
    workspaces: { project },
    command: image
      ? { command: '/usr/bin/node', args: ['/opt/anyswarm/dist/src/native-sessions/worker.js'] }
      : undefined,
    settings: {
      backend: 'pi',
      workspace: 'writable',
      model: required('MODEL'),
      effort: required('EFFORT'),
      baseUrl: required('BASE_URL'),
      apiKey: required('SESSION_KEY'),
      module: required('PI_MODULE'),
    },
  });
  const run = await startSwarm(
    { profiles: { worker }, timeout: '10m', maxConcurrent: 4, cleanupMs: 60000 },
    freeSwarm(goal),
  );
  const report = await run.result();
  console.log(
    JSON.stringify({
      outcome: report.outcome,
      resources: report.resources,
      projects: report.inventory?.projects,
    }),
  );
  if (report.outcome !== 'completed' || report.resources !== 'released') process.exitCode = 1;
}
