import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { defineSwarm, type Agent, type Controller, type Medium, type ReadSide, type RunRef, type Setup } from '@anyswarm/core/build';
import { localProvider, scriptExecutor, type Provider } from '@anyswarm/core/adapters';
import { openRecord } from '@anyswarm/core/analysis';
import { createHost } from '@anyswarm/core/run';
import {
  checkConfig, deadlineMs, denied, dispatchBudget, dropped, pageSize, Probe, turnMs,
  type Config, type Fault, type Message, type Sample, type Variant,
} from './protocol.js';

const input = (item: number) => ({ kind: 'input' as const, item });
const id = (requestId: string) => ({ requestId });

// Both references use fresh on-disk SQLite, a round-robin work queue, and the
// same bounded worker pool. A advances on delivery. B adds a durable application
// cursor, transactional deduplication and a current grant check at the sink.
async function reference(p: Probe, directory: string, reconcile: boolean) {
  const { readers, changes, permits } = p.config;
  const path = join(directory, 'reference.sqlite');
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA synchronous=FULL;
      CREATE TABLE events (reader INTEGER, item INTEGER, body TEXT);
      CREATE TABLE consumer (reader INTEGER PRIMARY KEY, cursor INTEGER, allowed INTEGER);
    `);
    if (reconcile) db.exec('CREATE UNIQUE INDEX once_only ON events(reader, item)');
    const insert = db.prepare('INSERT INTO events VALUES(?, ?, ?)');
    const guarded = db.prepare(`
      INSERT OR IGNORE INTO events SELECT reader, ?, ? FROM consumer WHERE reader=? AND allowed=1
    `);
    const status = db.prepare('SELECT cursor, allowed FROM consumer WHERE reader=?');
    const mark = db.prepare('UPDATE consumer SET cursor=? WHERE reader=?');
    const page = db.prepare('SELECT body FROM events WHERE reader=-1 AND item>=? ORDER BY item LIMIT ?');
    const queue: number[] = [];
    for (let reader = 0; reader < readers; reader++) {
      db.prepare('INSERT INTO consumer VALUES(?, 0, 1)').run(reader);
      queue.push(reader);
      p.leases.allocated.push(reader);
    }
    for (let item = 0; item < changes; item++) {
      insert.run(-1, item, JSON.stringify(input(item)));
      p.commitsMs.push(p.now());
    }
    p.timingMs.ready = p.now();

    async function drain() {
      while (queue.length) {
        const reader = queue.shift()!;
        const before = Number(status.get(reader)!.cursor);
        const through = Math.min(changes, before + pageSize);
        if (!reconcile) mark.run(through, reader);
        try {
          await p.consume(reader, {
            async read() {
              return page.all(before, pageSize).map(row => JSON.parse(String(row.body)).item);
            },
            async write(row) {
              const body = JSON.stringify({ kind: 'result', ...row });
              if (!reconcile) insert.run(reader, row.item, body);
              else if (!guarded.run(row.item, body, reader).changes && !status.get(reader)!.allowed) throw denied;
            },
            async revoke() {
              db.prepare('UPDATE consumer SET allowed=0 WHERE reader=?').run(reader);
            },
            async ack() {
              if (reconcile) mark.run(through, reader);
            },
          });
        } catch (error) {
          if (error !== dropped) throw error;
        }
        const after = status.get(reader)!;
        if (after.allowed && Number(after.cursor) < changes) queue.push(reader);
      }
    }
    const workers = await Promise.allSettled(Array.from({ length: permits }, drain));
    for (const worker of workers) if (worker.status === 'rejected') throw worker.reason;
    p.timingMs.idle = p.now();
    for (let reader = 0; reader < readers; reader++) {
      if (db.prepare('DELETE FROM consumer WHERE reader=?').run(reader).changes === 1) p.leases.released.push(reader);
    }
  } finally {
    db.close();
  }
  p.timingMs.closed = p.timingMs.exported = p.now();
  return { path, archive: null, recordBytes: null, members: null };
}

async function untilIdle(view: ReadSide & { readonly run: RunRef }, p: Probe) {
  // The outside observer never dispatches, reads a page or acknowledges work.
  const initial = await view.snapshot();
  const state = initial.state as { phase: string; quiescent: boolean };
  if (state.phase === 'open' && state.quiescent) {
    p.timingMs.idle = p.now();
    return;
  }
  for await (const fact of view.watch(view.run, { after: initial.cursor })) {
    if (fact.kind === 'run.quiescent') {
      p.timingMs.idle = p.now();
      return;
    }
  }
  throw Error('Closed without observing quiescence');
}

async function program(p: Probe, directory: string, controlled: boolean) {
  const { readers, changes, permits } = p.config;
  const members: Agent[] = [];
  let work: Medium;
  let output: Medium;
  const atWrite = Promise.withResolvers<void>();
  const withdrawn = Promise.withResolvers<void>();
  const indexes = new Map<string, number>();
  const provider = localProvider();
  const inventory: Provider = {
    ...provider,
    async allocate(agent, req, signal) {
      const lease = await provider.allocate(agent, req, signal);
      indexes.set(lease.resourceKey, indexes.size);
      p.leases.allocated.push(indexes.get(lease.resourceKey)!);
      return lease;
    },
    async release(lease, req) {
      const result = await provider.release(lease, req);
      if (result === 'released') p.leases.released.push(indexes.get(lease.resourceKey)!);
      return result;
    },
  };

  let unexpected: unknown;
  const executor = scriptExecutor(async port => {
    try {
      if (port.cause.kind !== 'change') throw Error('Expected automatic change activation');
      const wake = port.cause.wake;
      let proof: string;
      await p.consume(members.findIndex(a => a.id === port.self.id), {
        async read() {
          const page = await port.changes(wake, { limit: pageSize });
          proof = page.proof;
          return page.items.map(change => (change.data as { item: number }).item);
        },
        async write(row) {
          await port.invoke(output, 'append', { topic: 'answers', data: { kind: 'result', ...row } }, id('r-' + row.item));
        },
        async revoke() {
          atWrite.resolve();
          await withdrawn.promise;
        },
        async ack() {
          await port.ack(wake.subscription, proof, id('ack-' + port.activation.id));
        },
      });
    } catch (error) {
      if (error !== dropped) unexpected = error;
      throw error;
    }
  });

  const host = createHost({
    directory,
    window: 65_536, // the observation cursor can follow a full bounded sample
    retention: changes * readers + 2, // all rows remain available to the external probe
    profiles: { receiver: { provider: inventory, executor } },
  });
  const setup = async (env: Setup) => {
    const stream = (name: string, topics: string[]) =>
      env.mount(name, { ownership: 'owned', adapter: 'm1.stream', config: { topics } }, id('mount-' + name));
    work = await stream('work', controlled ? ['tasks'] : ['tasks', 'answers']);
    output = controlled ? await stream('output', ['answers']) : work;
    for (let reader = 0; reader < readers; reader++) {
      const name = 'reader-' + reader;
      const a = await env.spawn({ name, profile: 'receiver' }, id(name));
      members.push(a);
      const read = { topic: 'tasks', ops: ['read', 'subscribe'] };
      const write = { topic: 'answers', ops: ['append'] };
      await env.bind(a, work, controlled ? [read] : [read, write], { requestId: 'read-' + reader, ifVersion: 0 });
      if (controlled) await env.bind(a, output, [write], { requestId: 'write-' + reader, ifVersion: 0 });
      await env.wakeOn(a, { source: { medium: work, topic: 'tasks' }, after: 'now' }, id('wake-' + reader));
    }
    for (let item = 0; item < changes; item++) {
      await env.invoke(work, 'append', { topic: 'tasks', data: input(item) }, id('seed-' + item));
      p.commitsMs.push(p.now());
    }
    p.timingMs.ready = p.now();
  };
  const controller = async (admin: Controller) => {
    if (p.fault === 'revoked') {
      await atWrite.promise;
      try {
        const empty = (medium: Medium, key: string) =>
          admin.bind(members[0], medium, [], { requestId: key, ifVersion: 1 });
        await empty(output, 'withdraw');
        if (controlled) await empty(work, 'withdraw-input');
        withdrawn.resolve();
      } catch (error) {
        withdrawn.reject(error);
        throw error;
      }
    }
    if (controlled) {
      await untilIdle(admin, p);
      await admin.finish(null, id('finish'));
    }
  };
  // Only the withdrawal case needs an extra operator in the single-board Program.
  const definition = defineSwarm<null>({
    name: controlled ? 'separate-boards' : 'single-board',
    setup,
    ...(controlled || p.fault === 'revoked' ? { controller } : {}),
  });
  const handle = await host.start(definition, null, {
    maxMembers: readers, maxConcurrent: permits, maxQueue: readers, maxSubscriptions: readers,
    maxActivations: dispatchBudget(p.config), maxRedeliveries: 1, deadlineMs, turnMs,
  }, id('broadcast'));
  try {
    if (!controlled) {
      await untilIdle(handle, p);
      await handle.stop(id('external-stop'));
    }
    const result = await handle.result();
    p.timingMs.closed = p.now();
    if (unexpected) throw unexpected;
    for (const member of members) {
      const leases = await provider.find(member, id('inventory'));
      if (leases === 'unknown' || leases.length) throw Error('Outstanding resource after closure');
    }
    const bytes = await handle.exportRecord();
    p.timingMs.exported = p.now();
    const record = openRecord(bytes);
    const count = (kind: string) => [...record.history({ kind })].length;
    return {
      path: join(directory, handle.run.id, 'media.sqlite'),
      recordBytes: bytes.byteLength,
      members,
      archive: {
        verdict: record.verify().verdict,
        dispatches: count('activation.dispatched'),
        commits: count('medium.committed'),
        failedTurns: count('activation.failed'),
        gaps: count('evidence.gap') + count('subscription.gap') + count('subscription.blocked'),
        reportedReleased: result.resources === 'released' && result.execution === 'stopped' && !result.unresolved.length,
        outcome: result.outcome,
      },
    };
  } finally {
    await handle.stop(id('ensure-stop'));
  }
}

export async function runSample(config: Config, variant: Variant, fault: Fault, trial: number): Promise<Sample> {
  checkConfig(config);
  const directory = mkdtempSync(join(tmpdir(), 'anyswarm-eval-'));
  try {
    const p = new Probe(config, fault);
    const onCore = variant.startsWith('C-');
    const { path, recordBytes, archive, members } = onCore
      ? await program(p, directory, variant === 'C-controlled')
      : await reference(p, directory, variant === 'B-reconciled');
    // Open a new read-only connection after shutdown. The terminal status or
    // number of success replies cannot establish the number of actual effects.
    const reader = new DatabaseSync(path, { readOnly: true });
    const seeds: number[] = [];
    const rows: Sample['rows'] = [];
    try {
      const subjects = new Map<string, string>();
      if (members) {
        for (const r of reader.prepare('SELECT subject, response FROM media_receipts').iterate()) {
          const change = JSON.parse(String(r.response))?.value?.changeId;
          if (typeof change === 'string') subjects.set(change, String(r.subject));
        }
      }
      const sql = members ? 'SELECT change_id, body FROM media_changes ORDER BY rowid'
        : 'SELECT reader, body FROM events ORDER BY rowid';
      for (const row of reader.prepare(sql).iterate()) {
        const msg: Message = JSON.parse(String(row.body));
        const owner = msg.kind === 'input' ? -1 : msg.reader;
        if (members) {
          const expected = msg.kind === 'input' ? 'host' : members[msg.reader]?.id;
          if (!expected || subjects.get(String(row.change_id)) !== expected) throw Error('Wrong durable writer');
        } else if (row.reader !== owner) throw Error('Wrong application writer');
        if (msg.kind === 'input') seeds.push(msg.item);
        else if (msg.kind === 'result') rows.push({ reader: msg.reader, item: msg.item, value: msg.value });
        else throw Error('Unknown sink row');
      }
    } finally {
      reader.close();
    }
    return {
      variant, fault, trial, config: { ...config }, seeds, rows, archive, commitsMs: p.commitsMs,
      turns: p.turns, leases: p.leases, timingMs: p.timingMs, bytes: { database: statSync(path).size, record: recordBytes },
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
