// Calls the compiled pinned mini-router. The adapters represent controlled external input only.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
let body = '';
for await (const chunk of process.stdin) body += chunk;
const p = JSON.parse(body),
  directory = process.env.AGENSH_ROUTER_DIST;
const { groupMessagePayloads } = await import(pathToFileURL(join(directory, 'group_messages.js')));
const { Dispatcher } = await import(pathToFileURL(join(directory, 'dispatcher.js')));
const { EventStore } = await import(pathToFileURL(join(directory, 'state.js')));
const require = createRequire(join(directory, 'package.json'));
const { createPool } = require('mysql2/promise');
function event(key, value) {
  return { key, value };
}
function result(values, raw) {
  return {
    events: Object.entries(values).map(([k, v]) => event(k, v)),
    raw: { upstream: 'b1b4a11e67d5dae759240b56c2babbbbf1344f73', ...raw },
  };
}
async function run() {
  if (p.id === 'A05') {
    const batch = Array.from({ length: p.input.count }, (_, i) => ({
      id: i + 1,
      payload: {
        event_id: 'group-' + (i + 1),
        source: 'mattermost',
        target_agent: 'worker2',
        kind: 'post',
        summary: 'message-' + (i + 1),
        observed_at: i + 1,
        raw: { data: { post: JSON.stringify({ message: (i === 0 ? '@worker2 ' : '') + 'message-' + (i + 1) }) } },
      },
    }));
    const output = await groupMessagePayloads(batch, p.work, 'worker2');
    const notice = output.find((o) => o.kind === 'group_message_history');
    let history = [];
    if (notice)
      history = (await readFile(notice.raw.path, 'utf8'))
        .trim()
        .split('\n')
        .map((x) => JSON.parse(x));
    const value = {
      inline: output.filter((o) => o.kind === 'post').map((o) => Number(o.event_id.slice(6))),
      history: history.map((o) => o.id),
    };
    if (p.input.count > 32) value.mentions = notice.raw.mentions;
    return result(value, {
      calls: ['groupMessagePayloads'],
      output: output.map((o) =>
        o.kind === 'group_message_history'
          ? {
              ...o,
              summary: o.summary.replaceAll(p.work, '<work>'),
              raw: { ...o.raw, path: '<work>/' + o.raw.path.split('/').at(-1) },
            }
          : o,
      ),
      history,
      fileAccess: notice
        ? (await import('node:fs/promises')).stat(notice.raw.path).then((s) => s.mode & 0o777)
        : null,
    });
  }
  if (p.id === 'A02') {
    const db = createPool({ uri: process.env.MYSQL_DSN, connectionLimit: 2 });
    const state = new EventStore(process.env.MYSQL_DSN);
    try {
      await state.ensureSchema();
      const prompts = [],
        logs = [];
      let failed = false,
        logicalNow = 0;
      const nativePerformance = globalThis.performance;
      if (p.input.mode === 'absent')
        Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => logicalNow } });
      const channel = {
        prompt: async (rows) => {
          prompts.push(rows.map((x) => x.kind));
          if (['fail', 'recovery'].includes(p.input.mode) && !failed) {
            failed = true;
            throw Error('controlled ACP unavailable');
          }
          return { stopReason: 'end_turn' };
        },
        promptText: async (text) => ({ stopReason: 'end_turn' }),
        setPromptPrefix() {},
        needsInitialPrompt: () => !prompts.length,
      };
      const board = { enabled: false };
      const dispatch = new Dispatcher({
        agent: 'worker2',
        groupMessageDirectory: p.work,
        state,
        channel,
        board,
        onLog: (e) => logs.push(e),
        kickoff: {
          isKickoff: (x) => x.kind === 'dm' && x.summary === 'kickoff',
          waitMs: p.input.waitMs ?? 300000,
        },
      });
      for (const [source, kind, text] of [
        ['mattermost', 'post', 'group'],
        ['gitea', 'push', 'git'],
        ['system', 'notice', 'system'],
      ])
        await state.ingest(
          { event_id: text, source, target_agent: 'worker2', kind, summary: text, observed_at: 100, raw: {} },
          100,
        );
      if (p.input.mode !== 'absent')
        await state.ingest(
          {
            event_id: 'kickoff',
            source: 'mattermost',
            target_agent: 'worker2',
            kind: 'dm',
            summary: 'kickoff',
            observed_at: 100,
            raw: {},
          },
          100,
        );
      let waiting;
      if (p.input.mode === 'absent') {
        logicalNow = p.input.ticks[0];
        await dispatch.tick();
        const before = prompts.flat();
        logicalNow = p.input.ticks[1];
        await dispatch.tick();
        waiting = { before, at: prompts.flat() };
        Object.defineProperty(globalThis, 'performance', { configurable: true, value: nativePerformance });
      } else await dispatch.tick();
      if (p.input.mode === 'queued-before-kickoff' || p.input.mode === 'present') await dispatch.tick();
      if (p.input.mode === 'fail') await dispatch.tick();
      let early, late;
      if (p.input.mode === 'recovery') {
        early = (await state.claimRetryReady('worker2')).map((r) => r.payload.kind);
        await new Promise((r) => setTimeout(r, 1050));
        const retry = await state.claimRetryReady('worker2');
        late = retry.map((r) => r.payload.kind);
        await dispatch.dispatchSpecific(retry);
        await dispatch.tick();
      }
      const [rows] = await db.query('SELECT payload,state,attempts FROM events ORDER BY id');
      const states = rows.map((x) => ({ event: x.payload.event_id, state: x.state, attempts: x.attempts }));
      const value = { first: prompts[0] ?? [] };
      if (p.input.mode === 'absent') value.waiting = waiting;
      if (p.input.mode === 'recovery') {
        value.early = early;
        value.late = late;
        value.later = prompts.slice(1);
      } else if (p.input.mode === 'present') value.later = prompts[1] ?? [];
      value.states = states;
      return result(value, {
        calls: ['EventStore.ingest', 'Dispatcher.tick', 'Dispatcher.kickoffTurn', 'EventStore.markBatchSent'],
        prompts,
        logs,
        kickoffWaitMs: p.input.waitMs ?? 300000,
      });
    } finally {
      await state.close();
      await db.end();
    }
  }
  throw Error('Unknown router reference input');
}
try {
  const output = await run();
  if (output.raw.fileAccess instanceof Promise) output.raw.fileAccess = await output.raw.fileAccess;
  console.log(JSON.stringify(output));
} catch (error) {
  console.error(error.stack);
  console.log(JSON.stringify({ blocked: String(error), events: [], raw: { component: 'Agensh mini-router' } }));
  process.exitCode = 1;
}
