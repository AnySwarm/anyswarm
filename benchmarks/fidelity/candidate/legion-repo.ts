import { execFile } from 'node:child_process';
import { chmod, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Json } from '@anyswarm/core/build';
import {
  SharedMain,
  git,
} from '../../../examples/swarm-program/expressiveness/reference/legion/repository.js';
import { controlledSeats, names } from './legion-seats.js';
import { readSettings } from './legion-settings.js';
import { page } from './legion-board.js';
import type { Packet } from '../model.js';

const exec = promisify(execFile);
const list = (s: string) => (s ? s.split('\n').sort() : []);
type Files = Record<string, string>;
type Edit = { actor: string; path: string; text: string; message: string };
type Invoke = (actor: string, op: string, payload?: Json) => Promise<Record<string, Json>>;
async function write(dir: string, files: Files) {
  for (const [path, contents] of Object.entries(files)) {
    if (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]+$/.test(path)) throw Error('Unsafe fixture path');
    await writeFile(join(dir, path), contents);
  }
}
async function clone(repo: SharedMain, work: string) {
  const dir = join(work, 'review');
  await git(work, 'clone', '--no-local', repo.remote, dir);
  return dir;
}
async function untracked(dir: string) {
  return list(await git(dir, 'ls-files', '--others', '--exclude-standard'));
}
async function tree(dir: string) {
  return list(await git(dir, 'ls-tree', '-r', '--name-only', 'HEAD'));
}
async function initial(repo: SharedMain, nonce: string) {
  const heads = new Set<string>(),
    startersUntracked: Record<string, string[]> = {};
  for (const [actor, dir] of repo.directories) {
    heads.add(await git(dir, 'rev-parse', 'HEAD'));
    startersUntracked[actor] = await untracked(dir);
    await write(dir, { ['private-' + actor + '.txt']: nonce });
  }
  const privateAcrossPeers = [];
  for (const [actor, dir] of repo.directories) {
    const visiblePrivate = (await readdir(dir)).filter((file) => file.startsWith('private-')).sort();
    for (const file of visiblePrivate)
      if ((await readFile(join(dir, file), 'utf8')) !== nonce) throw Error('Wrong marker');
    privateAcrossPeers.push({ actor, visiblePrivate });
  }
  return {
    members: repo.directories.size,
    sameHead: heads.size === 1,
    mainFiles: await tree(repo.remote),
    startersUntracked,
    distinctWorkspaces: new Set(repo.directories.values()).size,
    privateAcrossPeers,
  };
}

async function surface(repo: SharedMain, invoke: Invoke, i: Files) {
  const actor = i.actor;
  const plan: [string, Record<string, Json>][] = [
    ['status', {}],
    ['diff', {}],
    ['commit', { files: [i.file], message: i.commitMessage }],
    ['sync', {}],
    ['publish', {}],
    ['publish', {}],
    ['post', { text: i.boardText }],
    ['read', { unread: true }],
    ['wait', { unread: true, timeout: 0 }],
  ];
  const tools = [];
  for (const [op, input] of plan) {
    if (op === 'commit') await write(repo.directory(actor), { [i.file]: i.text });
    const result = await invoke(actor, op, input);
    const tool = (['post', 'read', 'wait'].includes(op) ? 'message_board.' : 'local_workspace.') + op;
    tools.push({
      tool,
      input,
      fields: Object.keys(result).sort(),
      outcome: result.stage ?? result.error ?? 'accepted',
    });
  }
  const rejected = (result: Record<string, Json>) => (result.error ? 'rejected' : 'accepted');
  const missingCommit = rejected(
    await invoke(actor, 'commit', { files: [i.missingFile], message: i.invalidMessage }),
  );
  const emptyPost = rejected(await invoke(actor, 'post', { text: i.invalidPost }));
  return [
    { key: 'toolSurface', value: tools },
    { key: 'failedTools', value: { missingCommit, emptyPost } },
  ];
}
async function dirtySync(repo: SharedMain, invoke: Invoke, input: { actors: string[] }) {
  const [a, b] = input.actors;
  await write(repo.directory(a), { 'edit.txt': 'base\n' });
  await invoke(a, 'commit', { files: ['edit.txt'], message: 'base' });
  await invoke(a, 'publish');
  await invoke(b, 'sync');
  await write(repo.directory(b), { 'edit.txt': 'private edit\n' });
  const snapshot = async () => ({
    head: await git(repo.directory(b), 'rev-parse', 'HEAD'),
    index: await git(repo.directory(b), 'write-tree'),
    text: await readFile(join(repo.directory(b), 'edit.txt'), 'utf8'),
    remote: await git(repo.directory(b), 'rev-parse', 'team/main'),
  });
  const attempts = [];
  for (const update of [false, true]) {
    if (update) {
      await write(repo.directory(a), { 'other.txt': 'new remote\n' });
      await invoke(a, 'commit', { files: ['other.txt'], message: 'remote' });
      await invoke(a, 'publish');
    }
    const before = await snapshot(),
      result = await invoke(b, 'sync'),
      after = await snapshot();
    attempts.push({
      remoteUpdated: update,
      refusal: { ok: result.ok, stage: result.stage, files: result.files },
      unchanged: JSON.stringify(before) === JSON.stringify(after),
    });
  }
  await invoke(b, 'commit', { files: ['edit.txt'], message: 'private now committed' });
  const result = await invoke(b, 'sync');
  return [
    {
      key: 'dirtySync',
      value: {
        attempts,
        cleanSync: result.ok,
        keptPrivate: (await readFile(join(repo.directory(b), 'edit.txt'), 'utf8')) === 'private edit\n',
        receivedRemote: (await readFile(join(repo.directory(b), 'other.txt'), 'utf8')) === 'new remote\n',
      },
    },
  ];
}

async function selective(repo: SharedMain, invoke: Invoke, i: { selected: string; changes: Files }) {
  const [actor, peer] = names;
  const initialMain = await tree(repo.remote);
  await write(repo.directory(actor), i.changes);
  await invoke(actor, 'commit', { files: [i.selected], message: 'Share one change' });
  const beforePublish = await tree(repo.remote);
  const published = await invoke(actor, 'publish');
  await invoke(peer, 'sync');
  const publishedFiles = await tree(repo.remote);
  const peerFiles = (await readdir(repo.directory(peer))).filter((name) => name !== '.git').sort();
  const uncommittedStillPrivate = await untracked(repo.directory(actor));
  const head = await git(repo.remote, 'rev-parse', 'main');
  const { ok, stage, commits_pushed, synced } = await invoke(actor, 'publish');
  return {
    initialMain,
    beforePublish,
    publishedFiles,
    peerFiles,
    uncommittedStillPrivate,
    publish: { ok: published.ok, commits: published.commits_pushed },
    repeat: { ok, stage, commits_pushed, synced },
    repeatKeptHead: head === (await git(repo.remote, 'rev-parse', 'main')),
  };
}

async function mergeProbe(
  repo: SharedMain,
  invoke: Invoke,
  work: string,
  input: {
    actors: string[];
    initial: Files;
    initialMessage: string;
    separate: Edit[];
    conflict: Edit[];
    resolution: Edit;
  },
) {
  const [author, peer] = input.actors;
  await write(repo.directory(author), input.initial);
  await invoke(author, 'commit', { files: Object.keys(input.initial), message: input.initialMessage });
  await invoke(author, 'publish');
  await invoke(peer, 'sync');
  const change = async (edit: Edit) => {
    await write(repo.directory(edit.actor), { [edit.path]: edit.text });
    await invoke(edit.actor, 'commit', { files: [edit.path], message: edit.message });
  };
  const mainFiles = async (files: string[]) =>
    Object.fromEntries(
      await Promise.all(
        files.map(async (file) => [
          file,
          await exec('git', ['--git-dir', repo.remote, 'show', 'main:' + file]).then((o) => o.stdout),
        ]),
      ),
    );
  for (const edit of input.separate) await change(edit);
  const independentAccepted = [];
  for (const edit of input.separate) independentAccepted.push((await invoke(edit.actor, 'publish')).ok);
  const independentFiles = await mainFiles(input.separate.map((e) => e.path));
  await invoke(author, 'sync');
  for (const edit of input.conflict) await change(edit);
  await invoke(author, 'publish');
  const failed = await invoke(peer, 'publish');
  const marked = await readFile(join(repo.directory(peer), input.resolution.path), 'utf8');
  await change(input.resolution);
  const resolved = await invoke(peer, 'publish');
  const dir = await clone(repo, work);
  const paths = await tree(dir);
  const final = Object.fromEntries(
    await Promise.all(paths.map(async (file) => [file, await readFile(join(dir, file), 'utf8')])),
  );
  return {
    independentFiles,
    independentAccepted,
    conflict: { ok: failed.ok, stage: failed.stage, files: failed.files ?? [] },
    actualConflictMarkers: marked.includes('<<<<<<<') && marked.includes('>>>>>>>'),
    resolutionAccepted: resolved.ok,
    final,
    mergeCommits: Number(await git(dir, 'rev-list', '--merges', '--count', 'HEAD')),
    lockFiles: paths.filter((path) => path.startsWith('current_tasks/')),
  };
}

export async function repositoryProbe(packet: Packet) {
  const repo = await SharedMain.create(packet.work, names);
  for (const dir of repo.directories.values()) await write(dir, (packet.input.starters as Files) ?? {});
  const { result, raw, records } = await controlledSeats(repo, async ({ invoke }) => {
    switch (packet.id) {
      case 'L01':
        return [{ key: 'initialWorkspaces', value: await initial(repo, String(packet.input.nonce)) }];
      case 'L02':
        if (packet.vector === 'dirtySync')
          return dirtySync(repo, invoke, packet.input as { actors: string[] });
        return surface(repo, invoke, packet.input as Files);
      case 'L13':
        return [
          {
            key: 'selectivePublish',
            value: await selective(repo, invoke, packet.input as Parameters<typeof selective>[2]),
          },
        ];
      case 'L14':
        return [
          {
            key: 'integration',
            value: await mergeProbe(
              repo,
              invoke,
              packet.work,
              packet.input as Parameters<typeof mergeProbe>[3],
            ),
          },
        ];
      default:
        throw Error('Unknown repository vector');
    }
  });
  return {
    events: result,
    raw: { ...raw, graph: await git(repo.remote, 'log', '--pretty=%H %P %an %T') },
    records,
  };
}

type Assignment = {
  authors: string[];
  firstPatch: Files;
  secondPatch: Files;
  value: number;
  add: number;
  firstMessage: string;
  secondMessage: string;
  executableFiles: string[];
  post: string;
  ablationPath: string;
  reference: string;
};

/** Only the trusted, versioned arithmetic fixture is run here. Never pass it model-produced sources. */
export async function runCommand(dir: string, path: string) {
  try {
    const { stdout, stderr } = await exec(path, [], {
      cwd: dir,
      timeout: 5000,
      env: { PATH: process.env.PATH, PYTHONDONTWRITEBYTECODE: '1' },
    });
    return { exit: 0, stdout, stderr };
  } catch (error) {
    const { code, stdout, stderr } = error as { code: number; stdout: string; stderr: string };
    return { exit: code, stdout, stderr };
  }
}

export async function combined(packet: Packet) {
  const task = packet.input as Assignment;
  const repo = await SharedMain.create(packet.work, names);
  for (const dir of repo.directories.values()) await write(dir, { 'REFERENCE.md': task.reference });
  const [author, peer] = task.authors;
  const { result, raw, records } = await controlledSeats(
    repo,
    async ({ advance, finish, team, invoke, sent }) => {
      const publish = async (actor: string, files: Files, message: string) => {
        const contents = Object.fromEntries(
          Object.entries(files).map(([name, value]) => [
            name,
            value.replaceAll('$VALUE', String(task.value)).replaceAll('$ADD', String(task.add)),
          ]),
        );
        await write(repo.directory(actor), contents);
        for (const file of task.executableFiles)
          if (file in contents) await chmod(join(repo.directory(actor), file), 0o755);
        await invoke(actor, 'commit', { message, files: Object.keys(files) });
        return (await invoke(actor, 'publish')).ok;
      };
      await advance(60_000);
      for (const actor of names) if (actor !== author) await finish(actor);
      const first = await publish(author, task.firstPatch, task.firstMessage);
      await advance(100_000);
      await invoke(author, 'post', { text: task.post });
      await finish(author);
      const noticeRecipients = team.board
        .routes(team.board.entries()[0])
        .map(({ actor, kind }) => ({ actor, kind }));
      await advance(102_000);
      const actualWake = sent
        .filter((e) => String(e.input.reason).startsWith('wake:'))
        .map((e) => ({ actor: e.name, round: e.input.round, why: e.input.reason }));
      const result = await invoke(peer, 'read', { unread: true });
      await invoke(peer, 'sync');
      const peerSource = await readFile(join(repo.directory(peer), task.ablationPath), 'utf8');
      const second = await publish(peer, task.secondPatch, task.secondMessage);
      await finish(peer);
      await advance(7_200_000);
      const finals = [];
      for (const { name: actor } of sent.filter((r) => r.input.phase === 'final')) {
        const dir = repo.directory(actor);
        const sync = await invoke(actor, 'sync');
        const build = await runCommand(dir, './compile.sh');
        const run = await runCommand(dir, './executable');
        finals.push({
          actor,
          sync: sync.ok,
          buildExit: build.exit,
          exit: run.exit,
          stdout: run.stdout,
          tree: await git(dir, 'rev-parse', 'HEAD^{tree}'),
        });
      }
      await finish();
      return {
        noticeRecipients,
        actualWake,
        peerRead: page(result as Parameters<typeof page>[0]),
        publishAccepted: first && second,
        loopStatus: [team.loop.status()],
        peerSource,
        finals,
      };
    },
    packet.id === 'L18' ? await readSettings(packet.work) : undefined,
  );
  const { peerSource, finals, ...interaction } = result;
  const dir = await clone(repo, packet.work);
  const finalFiles = await tree(dir);
  const sameFinalTree = finals.length === names.length && new Set(finals.map((f) => f.tree)).size === 1;
  if (packet.id === 'L17')
    return {
      events: [{ key: 'finalBuilds', value: { finals, sameFinalTree, finalFiles } }],
      raw: { ...raw, graph: await git(repo.remote, 'log', '--pretty=%H %P %an %T') },
      records,
    };
  const independent = await runCommand(dir, './compile.sh');
  const original = await runCommand(dir, './executable');
  await unlink(join(dir, task.ablationPath));
  await unlink(join(dir, 'executable'));
  const rebuilt = await runCommand(dir, './compile.sh');
  const ablated = await runCommand(dir, './executable');
  const graph = await git(repo.remote, 'log', '--pretty=%H %P %an %T');
  return {
    events: [
      { key: 'interaction', value: { members: names, ...interaction } },
      {
        key: 'delivery',
        value: {
          peerSource,
          finals,
          sameFinalTree,
          independentBuild: independent.exit,
          independentExit: original.exit,
          independentStdout: original.stdout,
          ablatedBuild: rebuilt.exit,
          ablatedExit: ablated.exit,
          ablatedError: ablated.stderr.match(/(\w+Error):/)?.[1] ?? null,
          finalFiles,
        },
      },
    ],
    raw: { ...raw, graph, independent, original, rebuilt, ablated },
    records,
  };
}
