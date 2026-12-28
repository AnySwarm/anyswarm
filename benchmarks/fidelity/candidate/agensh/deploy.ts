import { appendFile, mkdir, readFile, writeFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { dockerEnvironment, type SessionCommand, type EnvironmentEvent } from '@anyswarm/core/sessions';
import { trialRoute, type RequestReceipt } from '../../../expressiveness/route.js';
import { restrictTcp } from '../../../expressiveness/network.js';
import {
  api,
  HttpFailure,
} from '../../../../examples/swarm-program/expressiveness/reference/agensh/platform.js';
import type { AgenshPrompts } from '../../../../examples/swarm-program/expressiveness/reference/agensh/instructions.js';
import { ServiceDeployment, command } from './services.js';
import { runAgenshLive, type AgenshLiveResult } from './live.js';
export type AgenshDeploymentOptions = {
  directory: string;
  image: string;
  archiveSha256: string;
  model: string;
  effort: string;
  traffic: 'controlled' | 'model';
  upstream: string;
  headers: Record<string, string>;
  brief: string;
  task?: string;
  taskDirectory?: string;
  seed?: 'task-documents' | 'empty';
  durationMs?: number;
  clockSpeed?: number;
  staggerMs?: number;
  tickMs?: number;
  binary?: string;
  command?: SessionCommand;
  instructions?: string;
  prompts?: AgenshPrompts;
  receipt?(receipt: RequestReceipt): void;
  /** Trusted fixture setup before any native member is created. */
  initialize?(deployment: ServiceDeployment): Promise<void>;
  observe?(event: Record<string, unknown>): void;
};
export type AgenshDeploymentResult = {
  run: AgenshLiveResult;
  scoring: { archive: string; head: string; sha256: string };
  image: { id: string; archiveSha256: string };
  receiptFile: string;
  resources: { workers: EnvironmentEvent[]; absent: string[]; servicesRemoved: boolean; forced: string[] };
};
const documents = ['README.md', 'MANUAL.txt', 'COPYING.md', 'COPYRIGHT'];
async function seedDocuments(
  deployment: ServiceDeployment,
  image: string,
  source: string,
  directory: string,
) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const container = deployment.namespace + '-assets';
  await command('docker', [
    'create',
    '--name',
    container,
    '--label',
    'anyswarm.fidelity=' + deployment.namespace,
    image,
  ]);
  try {
    for (const name of documents) {
      const target = join(directory, name);
      await command('docker', ['cp', container + ':' + source + '/' + name, target]);
      const stat = await lstat(target);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024)
        throw Error('Invalid trusted task document ' + name);
      const content = await readFile(target);
      let sha: string | undefined;
      try {
        sha = (
          await api<{ sha: string }>(
            deployment.gitUrl,
            '/api/v1/repos/team/main/contents/' + name,
            'GET',
            undefined,
            deployment.gitAdmin,
          )
        ).value.sha;
      } catch (error) {
        if (!(error instanceof HttpFailure) || error.status !== 404) throw error;
      }
      await api(
        deployment.gitUrl,
        '/api/v1/repos/team/main/contents/' + name,
        sha ? 'PUT' : 'POST',
        {
          branch: 'main',
          message: 'Seed task documentation ' + name,
          content: content.toString('base64'),
          ...(sha ? { sha } : {}),
        },
        deployment.gitAdmin,
      );
    }
  } finally {
    await command('docker', ['rm', container]);
  }
}
/** One independently scoped deployment. Headers and administration credentials
 * remain in this trusted process; workers receive per-activation model tickets
 * and only their own Git/Mattermost account credentials. */
export async function deployAgensh(options: AgenshDeploymentOptions): Promise<AgenshDeploymentResult> {
  if (!/^[a-f0-9]{64}$/.test(options.archiveSha256))
    throw Error('Require immutable candidate archive SHA-256');
  await mkdir(options.directory, { recursive: true, mode: 0o700 });
  const inspected = JSON.parse(await command('docker', ['image', 'inspect', options.image])) as Array<{
    Id: string;
    Config: { Labels?: Record<string, string> };
  }>;
  const image = inspected[0];
  if (image.Config.Labels?.['org.anyswarm.archive.sha256'] !== options.archiveSha256)
    throw Error('Task image is not bound to the requested installed archive');
  const deployment = new ServiceDeployment(join(options.directory, 'services')),
    workers: EnvironmentEvent[] = [],
    absent: string[] = [],
    forced: string[] = [];
  const receiptFile = join(options.directory, 'provider-receipts.jsonl');
  await writeFile(receiptFile, '', { mode: 0o600, flag: 'wx' });
  let receipts = Promise.resolve(),
    route: Awaited<ReturnType<typeof trialRoute>> | undefined,
    result: AgenshDeploymentResult | undefined;
  try {
    await deployment.start(options.prompts?.channelName);
    if (options.seed !== 'empty')
      await seedDocuments(
        deployment,
        options.image,
        options.taskDirectory ?? '/opt/programbench',
        join(options.directory, 'task-documents'),
      );
    const taskIssue = await api<{ number: number }>(
      deployment.gitUrl,
      '/api/v1/repos/team/main/issues',
      'POST',
      {
        title: 'ProgramBench task: ' + (options.task ?? 'jgm__pandoc.5caad90'),
        body: options.brief,
      },
      deployment.gitAdmin,
    );
    if (taskIssue.value.number !== 1) throw Error('Task must be Gitea Issue #1');
    await api(
      deployment.gitUrl,
      '/api/v1/repos/team/main/branch_protections',
      'POST',
      {
        branch_name: 'main',
        enable_push: true,
        enable_push_whitelist: true,
        push_whitelist_usernames: ['chairman'],
        push_whitelist_teams: [],
        required_approvals: 0,
        enable_merge_whitelist: true,
        merge_whitelist_usernames: [],
        merge_whitelist_teams: ['coders'],
        block_on_outdated_branch: false,
        enable_status_check: false,
      },
      deployment.gitAdmin,
    );
    await options.initialize?.(deployment);
    const metadata = JSON.parse(
      await command('docker', ['network', 'inspect', deployment.network]),
    ) as Array<{
      Internal: boolean;
      IPAM: { Config: Array<{ Gateway: string }> };
    }>;
    const gateway = metadata[0].IPAM.Config[0].Gateway;
    if (metadata[0].Internal !== true || !/^\d+\.\d+\.\d+\.\d+$/.test(gateway))
      throw Error('Require an isolated service bridge');
    route = await trialRoute({
      listen: gateway,
      upstream: options.upstream,
      headers: options.headers,
      model: options.model,
      effort: options.effort,
      observe: (receipt) => {
        receipts = receipts.then(() => appendFile(receiptFile, JSON.stringify(receipt) + '\n'));
        options.receipt?.(receipt);
      },
    });
    const environment = dockerEnvironment({
      root: join(options.directory, 'leases'),
      network: deployment.network,
      image: options.image,
      resources: { cpus: 2, memory: '4g', pidsLimit: 512 },
      startupMs: 60000,
      stopMs: 30000,
      observe: (event) => workers.push(event),
    });
    const port = Number(new URL(route.baseUrl).port),
      native = restrictTcp(
        options.command ?? { command: '/usr/bin/node', args: ['/opt/anyswarm/fidelity/agensh-worker.js'] },
        [port, 3000, 8065],
      );
    const run = await runAgenshLive({
      traffic: options.traffic,
      directory: join(options.directory, 'run'),
      environment,
      route,
      services: deployment.config,
      clientServices: { gitea: 'http://gitea:3000', mattermost: 'http://mattermost:8065' },
      task: { id: options.task ?? 'jgm__pandoc.5caad90', brief: options.brief },
      model: options.model,
      effort: options.effort,
      instructions: options.instructions,
      prompts: options.prompts,
      binary: options.binary ?? '/opt/anyswarm-backends/node_modules/.bin/codex',
      command: native,
      durationMs: options.durationMs,
      clockSpeed: options.clockSpeed,
      staggerMs: options.staggerMs,
      tickMs: options.tickMs,
      observe: options.observe,
    });
    const frozen = run.frozen as { archive?: string; head?: string; sha256?: string };
    if (!frozen.archive || !frozen.head || !frozen.sha256)
      throw Error('Shared deadline did not produce an immutable archive');
    result = {
      run,
      scoring: { archive: frozen.archive, head: frozen.head, sha256: frozen.sha256 },
      image: { id: image.Id, archiveSha256: options.archiveSha256 },
      receiptFile,
      resources: { workers, absent, servicesRemoved: false, forced },
    };
  } finally {
    const cleanupFailures: string[] = [];
    try {
      await route?.close();
    } catch (error) {
      cleanupFailures.push(String(error));
    }
    try {
      await receipts;
    } catch (error) {
      cleanupFailures.push(String(error));
    }
    for (const event of workers.filter((event) => event.kind === 'allocated')) {
      try {
        try {
          const remaining = JSON.parse(await command('docker', ['inspect', event.resourceId])) as Array<{
            Config: { Labels?: Record<string, string> };
          }>;
          if (remaining[0].Config.Labels?.['anyswarm.environment'] !== event.identity)
            throw Error('Worker resource ownership changed');
          forced.push(event.resourceId);
          await command('docker', ['rm', '--force', '--volumes', event.resourceId]);
        } catch (error) {
          const stderr = String((error as { stderr?: string }).stderr ?? '');
          if (!/No such (object|container)/i.test(stderr)) throw error;
        }
        try {
          await command('docker', ['inspect', event.resourceId]);
          throw Error('Owned worker remains after cleanup');
        } catch (error) {
          if (!/No such (object|container)/i.test(String((error as { stderr?: string }).stderr ?? '')))
            throw error;
        }
        absent.push(event.resourceId);
      } catch (error) {
        cleanupFailures.push(String(error));
      }
    }
    try {
      await deployment.close();
    } catch (error) {
      cleanupFailures.push(String(error));
    }
    if (cleanupFailures.length)
      await writeFile(join(options.directory, 'cleanup-errors.json'), JSON.stringify(cleanupFailures), {
        mode: 0o600,
      });
    if (result) {
      result.resources.servicesRemoved = deployment.closed;
      if (forced.length) result.run.errors.push('Workers required forced containment cleanup');
      result.run.errors.push(...cleanupFailures);
      await writeFile(join(options.directory, 'deployment-result.json'), JSON.stringify(result), {
        mode: 0o600,
      });
    }
  }
  if (!result) throw Error('No Agensh deployment result');
  return result;
}
