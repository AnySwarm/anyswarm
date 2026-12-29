import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHost, defineMedium, startSwarm, type AgentPort } from '@anyswarm/core';
import { localProvider, scriptExecutor, type ManagedDefinition } from '@anyswarm/core/adapters';

// Resolve shipped example bytes from the selected installed SDK, never the checkout.
const examples = new URL(
  '../../examples/swarm-program/expressiveness/reference/',
  import.meta.resolve('@anyswarm/core'),
);
const installed = (name: string) => import(new URL(name + '.js', examples).href);
const req = (requestId: string) => ({ requestId });
const bound = async (port: AgentPort, name: string) =>
  (await port.bindings()).find((binding) => binding.name === name)!.medium;

test('L supplement: over 64KiB of announcements cannot couple rejected post to successful Git publication', async () => {
  const [{ Team }, { SharedMain, git }] = await Promise.all([
    installed('legion/team'),
    installed('legion/repository'),
  ]);
  const directory = await mkdtemp(join(tmpdir(), 'm21-legion-large-'));
  const published = Promise.withResolvers<void>(),
    read = Promise.withResolvers<void>();
  const failures: unknown[] = [];
  let at = 0,
    sha = '',
    peerText = '',
    peerMessages: { body: string }[] = [];
  try {
    const repository = await SharedMain.create(directory, ['writer', 'reader']);
    const team = new Team({ names: ['writer', 'reader'], now: () => at, tickMs: 60000, repository });
    const executor = scriptExecutor(async (port) => {
      try {
        const actor = team.name(port.self.id),
          board = await bound(port, 'message_board'),
          workspace = await bound(port, 'local_workspace');
        if (actor === 'writer') {
          for (let index = 0; index < 40; index++) {
            const post = await port.invoke(
              board,
              'post',
              { text: String(index).padStart(4, '0') + 'x'.repeat(1996) },
              req('history-' + index),
            );
            assert.equal((post.value as { ok?: boolean }).ok, undefined);
            at += 5000;
          }
          assert.ok(
            Buffer.byteLength(JSON.stringify(team.board.read('writer', { limit: 100 }).messages)) > 65536,
          );
          await writeFile(join(repository.directory('writer'), 'result.txt'), 'verified Git contribution\n');
          await port.invoke(
            workspace,
            'commit',
            { files: ['result.txt'], message: 'contribution' },
            req('commit'),
          );
          const pushed = (await port.invoke(workspace, 'publish', {}, req('git-publish'))).value as {
            ok: boolean;
          };
          assert.equal(pushed.ok, true);
          sha = await git(repository.remote, 'rev-parse', 'main');
          const refused = (
            await port.invoke(
              board,
              'post',
              { text: 'REJECTED_ANNOUNCEMENT_' + 'z'.repeat(4001) },
              req('rejected-announcement'),
            )
          ).value;
          assert.deepEqual(refused, { ok: false, error: 'max_len' });
          assert.equal(await git(repository.remote, 'rev-parse', 'main'), sha);
          published.resolve();
        } else {
          await published.promise;
          await port.invoke(workspace, 'sync', {}, req('peer-sync'));
          peerText = await readFile(join(repository.directory('reader'), 'result.txt'), 'utf8');
          peerMessages = (
            (await port.invoke(board, 'read', { after: 39, limit: 1 }, req('peer-read'))).value as {
              messages: { body: string }[];
            }
          ).messages;
          read.resolve();
        }
      } catch (error) {
        failures.push(error);
        published.resolve();
        read.resolve();
        throw error;
      }
    });
    const run = await team.start({ provider: localProvider(), executor }, 5000);
    await read.promise;
    await run.stop(req('complete-probe'));
    const report = await run.result();
    assert.deepEqual(failures, []);
    assert.equal(peerText, 'verified Git contribution\n');
    assert.equal(peerMessages.length, 1);
    assert.ok(peerMessages.every((message) => !message.body.includes('REJECTED_ANNOUNCEMENT_')));
    assert.equal(team.board.read('reader', { limit: 100 }).messages.length, 40);
    assert.equal(await git(repository.remote, 'show', sha + ':result.txt'), 'verified Git contribution');
    assert.equal(report.resources, 'released');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('A supplement: durable history over 64KiB preserves Git effect while rejecting an announcement', async () => {
  const [{ ContextBoard }, { SharedMain, git }, { GitWorkspace }] = await Promise.all([
    installed('agensh/board'),
    installed('legion/repository'),
    installed('agensh/repository'),
  ]);
  const directory = await mkdtemp(join(tmpdir(), 'm21-agensh-large-'));
  const actors = new Map<string, string>(),
    published = Promise.withResolvers<void>();
  const failures: unknown[] = [];
  let board: any,
    sha = '',
    seen: unknown[] = [],
    peer = '';
  try {
    const repository = await SharedMain.create(directory, ['writer', 'reader']);
    board = new ContextBoard(join(directory, 'board.sqlite'));
    const context = defineMedium({
      name: 'context',
      attached: 'context',
      tools: [],
      grants: [{ topic: 'state', ops: ['publish', 'unfold'] }],
    });
    const profile = {
      provider: localProvider(),
      executor: scriptExecutor(async (port) => {
        try {
          const actor = actors.get(port.self.id)!,
            medium = await bound(port, 'context');
          const workspace = new GitWorkspace(repository.directory(actor));
          if (actor === 'writer') {
            for (let index = 0; index < 700; index++) {
              const value = (
                await port.invoke(
                  medium,
                  'publish',
                  { type: 'FACT', content: String(index).padStart(4, '0') + 'x'.repeat(96) },
                  req('history-' + index),
                )
              ).value as { status: string };
              assert.equal(value.status, 'admitted');
            }
            assert.ok(Buffer.byteLength(JSON.stringify(board.history())) > 65536);
            sha = await workspace.commit('result.txt', 'independent artifact\n', 'contribution');
            await workspace.git('push', 'team', 'HEAD:main');
            const rejected = (
              await port.invoke(
                medium,
                'publish',
                { type: 'SUGGESTION', content: 'REJECTED_ANNOUNCEMENT_WITHOUT_EVIDENCE' },
                req('announcement'),
              )
            ).value;
            assert.deepEqual(rejected, { status: 'rejected', reason: 'invalid-note' });
            assert.equal(await git(repository.remote, 'rev-parse', 'main'), sha);
            published.resolve();
          } else {
            await published.promise;
            await workspace.git('fetch', 'team', 'main');
            peer = await workspace.read('result.txt', 'team/main');
            seen = (await port.invoke(medium, 'unfold', { labels: ['G1', 'G700', 'G701'] }, req('peer-read')))
              .value as unknown[];
          }
        } catch (error) {
          failures.push(error);
          published.resolve();
          throw error;
        }
      }),
    };
    const run = await startSwarm(
      {
        profiles: { peer: profile },
        attached: { context: () => board.adapter(actors) },
        timeout: '8s',
        until: 'initial-turns',
      },
      async (s) => {
        for (const name of ['writer', 'reader']) {
          const member = await s.spawn({ name, profile: 'peer', use: [context], prompt: null });
          actors.set(member.id, name);
        }
      },
    );
    const report = await run.result();
    assert.deepEqual(failures, []);
    assert.equal(report.outcome, 'completed');
    assert.equal(report.resources, 'released');
    assert.equal(board.count, 700);
    assert.equal(peer, 'independent artifact');
    assert.equal(seen.length, 2);
    assert.doesNotMatch(JSON.stringify(seen), /REJECTED_/);
    assert.equal(await git(repository.remote, 'show', sha + ':result.txt'), 'independent artifact');
  } finally {
    board?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

function persisted(directory: string, runId: string) {
  const db = new DatabaseSync(join(directory, runId, 'media.sqlite'), { readOnly: true });
  try {
    return {
      values: Object.fromEntries(
        (
          db.prepare('SELECT key, body FROM media_values ORDER BY key').all() as {
            key: string;
            body: string;
          }[]
        ).map((row) => [row.key, JSON.parse(row.body)]),
      ),
      receipts: Number(db.prepare('SELECT COUNT(*) AS n FROM media_receipts').get()!.n),
    };
  } finally {
    db.close();
  }
}

async function scaleFixture(
  run: (trial: any, port: AgentPort) => Promise<void>,
  inject?: (base: ManagedDefinition) => ManagedDefinition,
) {
  const { scaleMASTrial } = await installed('scalemas/program');
  const directory = await mkdtemp(join(tmpdir(), 'm21-scale-installed-'));
  const names = new Map<string, string>(),
    failures: unknown[] = [];
  const trial = scaleMASTrial({
    members: ['red', 'blue', 'green', 'gold'],
    resources: [],
    prompt: 'controlled supplemental probe',
    autoSteps: false,
    onMember: (name: string, member: { id: string }) => names.set(member.id, name),
  });
  try {
    const managed = inject ? { ...trial.managed, knowledge: inject(trial.managed.knowledge) } : undefined;
    const handle = await createHost({
      directory,
      ...(managed ? { managed } : {}),
      profiles: {
        peer: {
          provider: localProvider(),
          executor: scriptExecutor(async (port) => {
            try {
              await run({ ...trial, actor: names.get(port.self.id), directory }, port);
            } catch (error) {
              failures.push(error);
              throw error;
            }
          }),
        },
      },
    }).start(trial.program, null, { ...trial.limits, deadlineMs: 5000, turnMs: 5000 }, req('scale'));
    const report = await handle.result();
    assert.deepEqual(failures, []);
    assert.equal(report.outcome, 'completed');
    assert.equal(report.resources, 'released');
    assert.deepEqual(report.unresolved, []);
    return { ...trial, persisted: persisted(directory, report.runId) };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
const message = { subtask: 'Test', artifact: 'test '.repeat(200), rationale: 'Source.', references: [] };

test('S supplement: installed four-member manual batch retains 59 publications and real receipt-backed search/visit', async () => {
  const published = Promise.withResolvers<void>();
  let searched = 0,
    visited = 0;
  const trial = await scaleFixture(async (trial, port) => {
    const medium = await bound(port, 'knowledge');
    if (trial.actor === 'red') {
      try {
        for (let index = 0; index < 59; index++) {
          const reply = await port.invoke(medium, 'publish_message', message, req('publish-' + index));
          assert.deepEqual(reply.value, { status: 'ok', address: 'm' + index });
          assert.equal((await port.lookup({ operationId: reply.operationId })).state, 'confirmed');
        }
      } finally {
        published.resolve();
      }
    } else if (trial.actor === 'blue') {
      await published.promise;
      const search = (await port.invoke(medium, 'search_datastore', { query: 'test' }, req('search')))
        .value as { messages: { address: string }[] };
      searched = search.messages.length;
      const visit = (
        await port.invoke(medium, 'visit_messages', { addresses: [search.messages[0].address] }, req('visit'))
      ).value as { messages: unknown[] };
      visited = visit.messages.length;
    }
  });
  assert.equal(trial.store.messages.length, 59);
  assert.equal(searched, 8);
  assert.equal(visited, 1);
  assert.equal(trial.persisted.receipts, 61);
  assert.equal(trial.persisted.values.metadata.count, 59);
  assert.equal(trial.persisted.values['actions-red'], 59);
  assert.equal(trial.persisted.values['actions-blue'], 2);
  assert.deepEqual(trial.store.actions, { red: 59, blue: 2, green: 0, gold: 0 });
  assert.equal(trial.store.groupStep, 0);
});

test('S supplement: installed citation rollback exposes no memory effect and same logical retry commits once', async () => {
  let fail = true;
  const trial = await scaleFixture(
    async (trial, port) => {
      if (trial.actor !== 'red') return;
      const medium = await bound(port, 'knowledge');
      await port.invoke(medium, 'publish_message', message, req('first'));
      const before = structuredClone({
        messages: trial.store.messages,
        actions: trial.store.actions,
        trace: trial.store.trace,
      });
      const diskBefore = persisted(trial.directory, port.self.run);
      const citation = { ...message, references: ['m0'], rationale: 'm0: supports the observation' };
      await assert.rejects(port.invoke(medium, 'publish_message', citation, req('same-logical')), {
        code: 'UNAVAILABLE',
      });
      assert.deepEqual(
        { messages: trial.store.messages, actions: trial.store.actions, trace: trial.store.trace },
        before,
      );
      assert.deepEqual(persisted(trial.directory, port.self.run), diskBefore);
      const result = await port.invoke(medium, 'publish_message', citation, req('same-logical'));
      assert.deepEqual(await port.invoke(medium, 'publish_message', citation, req('same-logical')), result);
      assert.deepEqual(result.value, { status: 'ok', address: 'm1' });
    },
    (base) => ({
      ...base,
      run(tx, action) {
        const value = base.run(tx, action);
        if (
          fail &&
          action.op === 'publish_message' &&
          (action.input as { references: string[] }).references.length
        ) {
          fail = false;
          assert.equal((tx.get('m0') as { weight: number }).weight, 0.3);
          throw Object.assign(Error('forced before commit'), { code: 'UNAVAILABLE' });
        }
        return value;
      },
    }),
  );
  assert.equal(trial.store.messages.length, 2);
  assert.equal(trial.store.messages[0].weight, 0.3);
  assert.equal(trial.store.actions.red, 2);
  assert.equal(trial.persisted.receipts, 2);
  assert.equal(trial.persisted.values.m0.weight, 0.3);
  assert.equal(trial.persisted.values['actions-red'], 2);
});

test('S supplement: out-of-spawn completion order advances each initial group step once despite duplicate notifications', async () => {
  const { setImmediate: drain } = await import('node:timers/promises');
  const { scaleMASTrial } = await installed('scalemas/program');
  const names = new Map<string, string>(),
    observed: string[] = [],
    failures: unknown[] = [];
  const order = ['blue', 'red', 'gold', 'green'];
  const trial = scaleMASTrial({
    members: ['red', 'blue', 'green', 'gold'],
    resources: [],
    prompt: 'controlled initial batch',
    onMember: (name: string, member: { id: string }) => names.set(member.id, name),
  });
  const base = scriptExecutor(async (port, signal) => {
    try {
      const actor = names.get(port.self.id)!,
        index = order.indexOf(actor);
      while (trial.store.groupStep < index) {
        signal.throwIfAborted();
        await drain();
      }
      assert.equal(trial.store.groupStep, index);
      observed.push(actor);
    } catch (error) {
      failures.push(error);
      throw error;
    }
  });
  const executor = {
    ...base,
    dispatch(...args: Parameters<typeof base.dispatch>) {
      const notify = args[6];
      args[6] = (state) => {
        notify?.(state);
        notify?.(state);
      };
      return base.dispatch(...args);
    },
  };
  const directory = await mkdtemp(join(tmpdir(), 'm21-scale-steps-'));
  try {
    const handle = await createHost({
      directory,
      profiles: { peer: { provider: localProvider(), executor } },
    }).start(trial.program, null, { ...trial.limits, deadlineMs: 3000, turnMs: 3000 }, req('ordered-batch'));
    const report = await handle.result();
    assert.deepEqual(failures, []);
    assert.deepEqual(observed, order);
    assert.equal(trial.store.groupStep, 4);
    assert.equal(report.outcome, 'completed');
    assert.equal(report.resources, 'released');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
