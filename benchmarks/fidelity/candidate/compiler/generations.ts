import { readFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { join } from 'node:path';
import { createHost } from '@anyswarm/core/run';
import {
  sessionProfile,
  dockerEnvironment,
  type ExecutionEnvironment,
  type EnvironmentEvent,
  type SessionEvent,
} from '@anyswarm/core/sessions';
import type { Lease } from '@anyswarm/core/adapters';
import { compilerTrial } from '../../../../examples/swarm-program/expressiveness/reference/compiler/program.js';
import { teamRepository, type GitEvent } from '../../../expressiveness/git/server.js';
import { cloneCommand } from '../../../expressiveness/git/team.js';
import { commandLines } from '../../../expressiveness/provision.js';
import { command } from '../../../../examples/swarm-program/expressiveness/reference/compiler/repository.js';
import { controlledResponses, prompts } from '../loopback.js';
import type { GitPacket } from '../G.js';
const shell = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";

/** Fresh Docker resources and native sessions; the action source is controlled
 * locally, while Codex originates and executes each actual shell request. */
export async function generationProbe(packet: GitPacket): Promise<any> {
  const image = process.env.FIDELITY_WORKER_IMAGE;
  if (!image)
    return {
      blocked: 'Set FIDELITY_WORKER_IMAGE to the candidate SDK image with native Codex installed',
      events: [],
      raw: { dependency: 'FIDELITY_WORKER_IMAGE' },
    };
  const network = 'anyswarm-fidelity-g-' + randomUUID();
  const docker = async (...args: string[]) => {
    const result = await command(packet.work, '/usr/bin/docker', args);
    if (result.exit) throw Error('Docker ' + args[0] + ' failed: ' + result.stderr);
    return result.stdout.trim();
  };
  const metadata = JSON.parse(await docker('image', 'inspect', image))[0];
  const archive = createHash('sha256')
    .update(await readFile('sdk.tgz'))
    .digest('hex');
  if (metadata.Config.Labels?.['org.anyswarm.archive.sha256'] !== archive)
    return {
      blocked: 'Compiler generation Worker differs from candidate archive',
      raw: { archive, imageId: metadata.Id },
      events: [],
    };
  const imageId = metadata.Id;
  await docker('network', 'create', '--internal', '--opt', 'com.docker.network.bridge.enable_icc=false', network);
  const environmentEvents: EnvironmentEvent[] = [],
    native: SessionEvent[] = [],
    gitEvents: GitEvent[] = [],
    rounds: { generation: number; freshWorkspace: boolean; progress: string[] }[] = [],
    leases = new Map<string, Lease>();
  let endpoint: Awaited<ReturnType<typeof controlledResponses>> | undefined,
    repository: Awaited<ReturnType<typeof teamRepository>> | undefined,
    handle: Awaited<ReturnType<ReturnType<typeof createHost>['start']>> | undefined;
  try {
    const metadata = JSON.parse(await docker('network', 'inspect', network))[0];
    const listen = metadata.IPAM.Config[0].Gateway as string;
    repository = await teamRepository({
      directory: join(packet.work, 'git-service'),
      listen,
      mode: 'shared',
      protectedPaths: [],
      seed: { 'README.md': 'Shared team progress.\n' },
      observe: (event) => gitEvents.push(event),
    });
    const base = dockerEnvironment({
      root: join(packet.work, 'leases'),
      image: imageId,
      network,
      observe: (event) => environmentEvents.push(event),
    });
    const environment: ExecutionEnvironment = {
      ...base,
      provider: {
        ...base.provider,
        async allocate(agent, request, signal) {
          const lease = await base.provider.allocate(agent, request, signal);
          leases.set(agent.id, lease);
          await commandLines(
            base,
            lease,
            cloneCommand(repository!.url, agent.id, repository!.authorize(agent.id)),
            signal,
          );
          return lease;
        },
      },
    };
    const privatePath = String(packet.input.privatePath),
      privateValue = String(packet.input.privateValue);
    endpoint = await controlledResponses(
      (body) => {
        if (
          body.input.some((item) => ['custom_tool_call_output', 'function_call_output'].includes(item.type ?? ''))
        )
          return 'Published checkpoint and inspected the fresh workspace.';
        const generation = prompts(body).join('\n').includes('generation 2') ? 2 : 1;
        const script =
          generation === 1
            ? `set -eu\ntest ! -e ${shell(privatePath)}\nprintf '%s' ${shell(privateValue)} > ${shell(privatePath)}\nprintf 'generation 1 completed\\n' >> README.md\ngit add README.md\ngit commit -m 'Publish generation one progress'\ngit push origin HEAD:main\nnode -e ${shell(`console.log(JSON.stringify({generation:1,freshWorkspace:true,progress:require('fs').readFileSync('README.md','utf8').trim().split('\\n')}))`)}\n`
            : `set -eu\ntest ! -e ${shell(privatePath)}\ntest -f README.md\ncat README.md\nprintf 'generation 2 completed\\n' >> README.md\ngit add README.md\ngit commit -m 'Publish generation two progress'\ngit push origin HEAD:main\nnode -e ${shell(`console.log(JSON.stringify({generation:2,freshWorkspace:!require('fs').existsSync(${JSON.stringify(privatePath)}),progress:require('fs').readFileSync('README.md','utf8').trim().split('\\n')}))`)}\n`;
        return { name: 'exec_command', args: { cmd: script, max_output_tokens: 1000 } };
      },
      8,
      false,
      listen,
    );
    const trial = compilerTrial({
      names: [packet.input.members[0]],
      generations: 2,
      remote: repository.url,
      prompt: 'Read the public progress and publish one checkpoint. Keep private scratch out of Git.',
    });
    const profile = sessionProfile({
      environment,
      command: { command: '/usr/bin/node', args: ['/opt/anyswarm/dist/src/native-sessions/worker.js'] },
      tools: [],
      settings: {
        backend: 'codex',
        model: 'fidelity-controlled',
        effort: 'medium',
        baseUrl: endpoint.baseUrl,
        apiKey: 'local-controlled-only',
        workspace: 'writable',
        instructions: trial.roles.peer.instructions,
      },
      observe: (event) => {
        native.push(event);
      },
    });
    // Inspect frozen filesystem bytes after each turn and before release. Each
    // generation's native session remains distinct, and no state is copied over.
    const stop = profile.executor.stop;
    profile.executor.stop = async (agent, request) => {
      const state = await stop(agent, request);
      if (state === 'stopped') {
        const lease = leases.get(agent.id)!;
        const progress = new TextDecoder()
          .decode(await base.readFile(lease, 'README.md', 4096))
          .trim()
          .split('\n');
        let visible = false;
        try {
          await base.readFile(lease, privatePath, 4096);
          visible = true;
        } catch {}
        const generation = rounds.length + 1;
        rounds.push({ generation, freshWorkspace: generation === 1 ? visible : !visible, progress });
        repository!.revoke(agent.id);
      }
      return state;
    };
    const host = createHost({ profiles: { peer: profile } });
    handle = await host.start(
      trial.program,
      null,
      { ...trial.limits, turnMs: 60_000, deadlineMs: 180_000 },
      { requestId: 'compiler-generations' },
    );
    const report = await handle.result();
    if (report.resources !== 'released' || report.execution !== 'stopped')
      throw Error(
        'Fresh generations did not release containers: ' +
          JSON.stringify({ report, native, environmentEvents, requests: endpoint.trace }),
      );
    if (endpoint.trace.errors.length) throw Error(endpoint.trace.errors.join('; '));
    if (rounds.length !== 2 || native.filter((event) => event.type === 'session').length !== 2)
      throw Error('Two fresh native sessions were not observed: ' + JSON.stringify({ rounds, native }));
    const tree = join(packet.work, 'public-tree');
    await repository.exportTree(tree);
    const progress = (await readFile(join(tree, 'README.md'), 'utf8')).trim().split('\n');
    return {
      events: [
        {
          key: 'generations',
          value: {
            containers: new Set(
              environmentEvents.filter((event) => event.kind === 'allocated').map((event) => event.resourceId),
            ).size,
            rounds,
          },
        },
        { key: 'publicProgress', value: progress },
      ],
      records: [Buffer.from(await handle.exportRecord()).toString('utf8')],
      raw: {
        imageId,
        archive,
        environment: environmentEvents,
        native,
        requests: endpoint.trace,
        git: gitEvents,
        report,
      },
    };
  } finally {
    await handle?.stop({ requestId: 'cleanup' });
    await endpoint?.close();
    await repository?.close();
    const containers = (await docker('ps', '-aq', '--filter', 'network=' + network)).split('\n').filter(Boolean);
    for (const container of containers) await docker('rm', '--force', container);
    await docker('network', 'rm', network);
  }
}
