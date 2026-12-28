import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { openRecord } from '@anyswarm/core/analysis';
import {
  sessionProfile,
  type ExecutionEnvironment,
  type NativeInput,
  type SessionEvent,
} from '@anyswarm/core/sessions';
import { Team, teamTools } from '../../../examples/swarm-program/expressiveness/reference/legion/team.js';
import { workspaceTool } from '../../../examples/swarm-program/expressiveness/reference/legion/repository.js';
import { readSettings } from '../candidate/legion-settings.js';
import { restrictTcp } from '../../expressiveness/network.js';
import { commandLines, provision } from '../../expressiveness/provision.js';
import { teamRepository, type GitEvent } from '../../expressiveness/git/server.js';
import { trialRoute, type RequestReceipt } from '../../expressiveness/route.js';
import { log, type Options } from './types.js';
const exec = promisify(execFile);
const names = ['agent-001', 'agent-002', 'agent-003', 'agent-004'];

/** Run a scoped Git command in the calling worker's container, on the same
 * checkout as the native editor. Never interpret a file path as a shell command. */
async function sandboxGit(seat: { container: string; project: string }, ports: number[], args: string[]) {
  const git = restrictTcp(
    { command: '/usr/bin/git', args: ['-c', 'core.hooksPath=/dev/null', '--literal-pathspecs', ...args] },
    ports,
  );
  const result = await exec(
    '/usr/bin/docker',
    [
      'exec',
      '--user',
      '1000:1000',
      '--workdir',
      seat.project,
      seat.container,
      '/usr/bin/env',
      '-i',
      'PATH=/usr/bin:/bin',
      'HOME=/tmp',
      'GIT_TERMINAL_PROMPT=0',
      'GIT_MERGE_AUTOEDIT=no',
      'GIT_CONFIG_NOSYSTEM=1',
      'GIT_CONFIG_GLOBAL=/dev/null',
      git.command,
      ...(git.args ?? []),
    ],
    { timeout: 35_000, maxBuffer: 2 * 1024 * 1024 },
  );
  return result.stdout.trimEnd();
}

export async function deployLegion(options: Options) {
  if (!options.templateDirectory || !options.instructions)
    throw Error('Missing actual team and task instructions');
  const prompts = await readSettings(options.templateDirectory);
  const deployment = await provision('docker', options.directory, options);
  const calls: unknown[] = [],
    native: SessionEvent[] = [],
    history: GitEvent[] = [],
    requests: RequestReceipt[] = [];
  const seats = new Map<string, { container: string; project: string }>();
  const route = await trialRoute({
    ...options,
    listen: deployment.listen,
    observe: (r) => {
      requests.push(r);
      log(options.directory, 'provider', r);
    },
  }).catch(async (e) => {
    await deployment.close();
    throw e;
  });
  let remote: Awaited<ReturnType<typeof teamRepository>> | undefined;
  let handle: Awaited<ReturnType<Team['start']>> | undefined;
  let start = 0,
    origin: number | undefined;
  try {
    if (deployment.proof.candidateDigest !== options.archiveSha256) throw Error('Legion worker archive mismatch');
    const git = (remote = await teamRepository({
      directory: join(options.directory, 'git'),
      listen: deployment.listen,
      seed: {},
      protectedPaths: [],
      mode: 'shared',
      observe: (e) => history.push(e),
    }));
    route.signal.addEventListener('abort', () => git.seal(), { once: true });
    const ports = [route.baseUrl, git.url].map((url) => Number(new URL(url).port));
    const base = deployment.connect(ports[0]);
    const now = () => (origin === undefined ? 0 : Math.floor(performance.now() - origin));
    const work = Math.floor((options.durationMs * 5) / 6);
    const team = new Team({
      names,
      now,
      prompts,
      timing: { work, final: options.durationMs - work },
      repository: {
        tool: (name, op, input) =>
          workspaceTool((...args) => sandboxGit(seats.get(name)!, ports, args), op, input),
      },
      onCall: ({ subject, generation, operationId, op, input }, actor, value) => {
        const item = { at: now(), actor, subject, generation, operationId, op, input, value };
        calls.push(item);
        log(options.directory, 'operations', item);
      },
    });
    const environment: ExecutionEnvironment = {
      ...base,
      async execute(lease, command, io) {
        const { self, activation }: NativeInput = JSON.parse(io.input);
        const name = team.name(self.id);
        try {
          if (!seats.has(name)) {
            const worker = deployment.proof.remote.find(
              (r) => r.identity === lease.resourceKey && r.kind === 'allocated',
            );
            if (!worker || !/^[a-f0-9]{64}$/.test(worker.resourceId)) throw Error('Unknown workspace identity');
            const authorization =
              'Authorization: Basic ' + Buffer.from(self.id + ':' + git.authorize(self.id)).toString('base64');
            const lines = await commandLines(
              base,
              lease,
              {
                command: '/bin/sh',
                args: [
                  '-ec',
                  `
git --config-env=http.extraHeader=TEAM_AUTH clone -q -o team --branch main --single-branch "$TEAM_URL" .
git config --local user.name "$TEAM_NAME"
git config --local user.email "$TEAM_NAME@team.invalid"
git config --local http.extraHeader "$TEAM_AUTH"
test -z "$(git ls-tree HEAD)"
for name in README.md LICENSE-MIT LICENSE-APACHE doc executable; do ln -s "/opt/programbench/$name" "$name"; done
test ! -r ./executable && test -x ./executable
pwd`,
                ],
                env: { TEAM_URL: git.url, TEAM_AUTH: authorization, TEAM_NAME: name },
              },
              io.signal,
            );
            const project = lines.at(-1);
            if (!project?.startsWith('/workspace/projects/')) throw Error('Expected a worker-private checkout');
            seats.set(name, { project, container: worker.resourceId });
          }
          return await base.execute(lease, command, io);
        } finally {
          route.revoke(activation.id);
        }
      },
    };
    const profile = sessionProfile({
      environment,
      command: restrictTcp(deployment.command, ports),
      tools: teamTools,
      stopMs: 30_000,
      settings(agent, activation) {
        if (origin === undefined) {
          start = route.start(options.durationMs);
          origin = performance.now();
        }
        return {
          backend: options.backend,
          workspace: 'writable',
          model: options.model,
          effort: options.effort,
          ...(options.backend === 'pi' && {
            module: '/opt/pi/node_modules/@earendil-works/pi-coding-agent/dist/index.js',
          }),
          instructions: [
            options.instructions,
            prompts.team,
            'Use the session tools with underscores in place of dots. Your private checkout is the current directory. The reference and documentation are untracked links into /opt/programbench. Remove the executable link before building. Never commit links, binaries or the starter documentation.',
          ].join('\n'),
          apiKey: route.issue(agent.id, activation.id),
          baseUrl: route.baseUrl,
        };
      },
      observe: (event) => {
        native.push(event);
        log(options.directory, 'native', { at: now(), ...event });
      },
    });
    handle = await team.start(profile, options.durationMs + 120_000);
    let finished = false;
    const completion = handle.result().then((report) => {
      finished = true;
      return report;
    });
    while (!finished) {
      if (route.signal.aborted) {
        // A deadline is a request to stop. Only the final report establishes release.
        await handle.stop({ requestId: 'window-closed' });
        break;
      }
      const submitted = await team.advance(handle);
      if (submitted.length) log(options.directory, 'clock', { at: now(), submitted });
      await delay(250);
    }
    const report = await completion;
    route.seal();
    const head = await git.head();
    await git.exportTree(join(options.directory, 'tree'), head);
    const record = await handle.exportRecord();
    return {
      start,
      elapsed: now(),
      head,
      status: team.loop.status(),
      report,
      record: Buffer.from(record).toString('utf8'),
      verification: openRecord(record).verify().verdict,
      history,
      native,
      calls,
      requests,
      workspace: deployment.proof,
      members: names.map((name) => ({ name, id: team.member(name).id })),
    };
  } finally {
    route.seal();
    try {
      await handle?.stop({ requestId: 'cleanup' });
    } finally {
      try {
        await remote?.close();
      } finally {
        try {
          await route.close();
        } finally {
          await deployment.close();
        }
      }
    }
  }
}
