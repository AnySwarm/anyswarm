import { constants } from 'node:fs';
import { link, mkdir, open, readFile, realpath, unlink } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest, openStore } from './store.mjs';

const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const maxFileBytes = 128 * 1024;
const maxWorkers = 2;

export async function startDaemon({ directory, project, files, execution }) {
  const root = await realpath(project);
  const allowed = new Set(files);
  await mkdir(join(directory, 'artifacts'), { recursive: true, mode: 0o700 });
  await mkdir(join(directory, 'replies'), { recursive: true, mode: 0o700 });
  const store = openStore(join(directory, 'state.db'));
  store.recover();
  const active = new Map();
  const live = new Map();
  const lifecycle = new Map(store.status().instances.filter(item => item.lifecycle?.cleanup === 'pending')
    .map(item => [item.runtimeId, item]));
  let openingWorkers = 0;
  let router;
  let routing;
  let timer;
  let shutdown;
  let stopping = false;
  let fault;
  let recoveryInProgress = true;

  function wake() {
    if (stopping || fault || recoveryInProgress) return;
    queueMicrotask(() => {
      if (stopping || fault || recoveryInProgress) return;
      try { dispatch(); }
      catch (error) { failHost(error); }
    });
  }

  function failHost(error) {
    fault = error.message;
    clearTimeout(timer);
  }

  async function acquire(role, session, path, initial, onIdentity) {
    let identity;
    try {
      return await execution.open({
        role, session, path, initial,
        onRuntime(instance) {
          identity = { ...instance, role, session };
          store.bind(session, identity);
          lifecycle.set(instance.runtimeId, identity);
          onIdentity?.(instance.runtimeId);
        },
        onAgent(agentId) {
          store.setAgent(identity.runtimeId, agentId);
          identity.agentId = agentId;
        },
      });
    } catch (error) {
      if (error.runtimeId && error.receipt) {
        recordCleanup(error.runtimeId, error.receipt);
      }
      throw error;
    }
  }

  const recovering = reconcile();
  recovering.then(() => { recoveryInProgress = false; wake(); }, failHost);

  async function reconcile() {
    for (const instance of lifecycle.values()) {
      if (!execution.reconcile) continue;
      let receipt;
      try { receipt = await execution.reconcile(instance); }
      catch (error) { receipt = { cleanup: 'pending', reason: error.code ?? 'recovery-failed' }; }
      recordCleanup(instance.runtimeId, receipt);
    }
  }

  async function retire(handle) {
    let receipt;
    try { receipt = await handle.close(); }
    catch (error) { receipt = { cleanup: 'pending', reason: error.code ?? 'close-failed' }; }
    recordCleanup(handle.runtimeId, receipt);
    return receipt;
  }

  function recordCleanup(runtimeId, receipt) {
    store.setReceipt(runtimeId, receipt);
    const instance = lifecycle.get(runtimeId);
    if (receipt.cleanup === 'complete') lifecycle.delete(runtimeId);
    else if (instance) instance.lifecycle = receipt;
  }

  function dispatch() {
    const now = Date.now();
    for (const event of store.ready()) {
      if (active.size >= maxWorkers) break;
      if (active.has(event.session)) continue;
      if (!live.has(event.session) && [...lifecycle.values()].filter(item => item.role === 'worker').length >= maxWorkers &&
          ![...live.keys()].some(id => !active.has(id))) continue;
      store.move(event.id, 'ready', 'running');
      const task = work(event).catch(failHost).finally(() => {
        active.delete(event.session);
        wake();
      });
      active.set(event.session, task);
    }
    if (!routing) {
      const routerPending = !router && [...lifecycle.values()].some(item => item.role === 'router');
      const event = store.list('sending')[0] ??
        (routerPending ? undefined : store.list('replying')[0] ?? store.next(now));
      if (event) {
        routing = route(event).catch(failHost).finally(() => { routing = undefined; wake(); });
      }
    }
    clearTimeout(timer);
    const due = store.nextTimer(now);
    if (due !== null) timer = setTimeout(wake, Math.min(2_147_483_647, Math.max(due - Date.now(), 1)));
  }

  async function route(event) {
    if (event.status === 'sending') {
      await send(event, event.reply);
      return;
    }
    const from = event.status === 'replying' ? 'drafting' : 'routing';
    store.move(event.id, event.status, from);
    let decision;
    let assignment;
    try {
      if (!router) {
        if ([...lifecycle.values()].some(item => item.role === 'router')) {
          throw new Error('A previous Router runtime still has pending cleanup');
        }
        router = await acquire('router', '$router', '', null);
      }
      const candidates = event.session === '$inbox' && from === 'routing'
        ? store.sessions().filter(candidate => candidate.path && allowed.has(candidate.path) &&
          (!event.path || event.path === candidate.path)).slice(0, 32)
          .map(({ id, path, waitingForInput }) => ({ id, path, waitingForInput }))
        : [];
      const stage = from === 'drafting' ? 'replyRouter' : 'router';
      store.recordExecution(event.id, from, { [stage]: {
        runtimeId: router.runtimeId,
        agentId: router.agentId,
        requestId: (from === 'drafting' ? 'final-' : 'route-') + event.id,
      } });
      decision = await router.route(event, from === 'drafting' ? event.result : null, candidates);
      if (!['work', 'reply', 'wait'].includes(decision.action) || typeof decision.text !== 'string' ||
          !decision.text.trim() || decision.text.length > 6000) throw new Error('Invalid Router decision');
      if (decision.action === 'work') {
        if (from !== 'routing') throw new Error('Worker completion can only reply or wait for input');
        if (event.session === '$inbox') {
          const selected = candidates.find(candidate => candidate.id === decision.session);
          if (!selected) throw new Error('Router must select an authorized existing session');
          await scopedFile(root, selected.path, allowed);
          assignment = { session: selected.id, path: selected.path };
        } else if (!event.path || (decision.session !== undefined && decision.session !== event.session)) {
          throw new Error('Router cannot change a declared session or work without an allowed file');
        }
      } else if (decision.session !== undefined) {
        throw new Error('Replies cannot target a different session');
      }
    } catch (error) {
      if (router) {
        await retire(router);
        router = undefined;
      }
      store.move(event.id, from, error.unknown ? 'unknown' : 'failed', {
        result: { ...store.status(event.id).result, stage: 'router', reason: error.code ?? error.message },
      });
      return;
    }
    if (decision.action === 'work') {
      store.move(event.id, from, 'ready', { route: decision, assignment });
      return;
    }
    const reply = { id: event.id, session: event.session, text: decision.text, result: event.result,
      ...(decision.action === 'wait' && { waitingForInput: true }) };
    store.move(event.id, from, 'sending', { reply });
    await send(event, reply);
  }

  async function send(event, reply) {
    const path = join(directory, 'replies', event.id + '.json');
    await publish(path, Buffer.from(JSON.stringify(reply, null, 2) + '\n'));
    store.move(event.id, 'sending', 'delivered', { reply: { ...reply, path } });
  }

  async function work(event) {
    let worker = live.get(event.session);
    let instance;
    try {
      const source = await scopedFile(root, event.path, allowed);
      if (!worker) {
        const older = [...live.entries()].find(([id]) => id !== event.session && !active.has(id));
        const workerCount = [...lifecycle.values()].filter(item => item.role === 'worker').length;
        if (workerCount >= maxWorkers && older) {
          live.delete(older[0]);
          await retire(older[1]);
        }
        if ([...lifecycle.values()].filter(item => item.role === 'worker').length + openingWorkers >= maxWorkers) {
          store.move(event.id, 'running', 'ready');
          return;
        }
        openingWorkers++;
        try {
          const previous = store.session(event.session)?.artifact;
          const initial = previous
            ? await readBounded(previous.path, previous.sha256)
            : await readBounded(source);
          worker = await acquire('worker', event.session, event.path, initial, runtimeId => {
            store.recordExecution(event.id, 'running', { runtimeId });
          });
          live.set(event.session, worker);
        } finally { openingWorkers--; }
      }
      instance = { runtimeId: worker.runtimeId, agentId: worker.agentId, requestId: 'work-' + event.id };
      store.recordExecution(event.id, 'running', instance);
      const result = await worker.work(event);
      const path = join(directory, 'artifacts', event.id + '.md');
      if (!Buffer.isBuffer(result.bytes) || !result.bytes.length || result.bytes.length > maxFileBytes) {
        throw new Error('Missing or oversized Worker snapshot');
      }
      const sha256 = digest(result.bytes);
      await publish(path, result.bytes);
      await readBounded(path, sha256);
      store.completeWork(event, {
        ...instance, inputId: result.inputId, summary: result.summary,
        artifact: { path, sha256, bytes: result.bytes.length },
      });
    } catch (error) {
      if (worker) {
        live.delete(event.session);
        await retire(worker);
      }
      store.move(event.id, 'running', error.unknown ? 'unknown' : 'failed', {
        result: { ...store.status(event.id).result, stage: 'worker', reason: error.code ?? error.message },
      });
    }
  }

  async function submit(raw) {
    if (stopping || fault) throw new Error(fault ?? 'Host is stopping');
    const event = validateEvent(raw);
    if (event.path) await scopedFile(root, event.path, allowed);
    if (stopping || fault) throw new Error(fault ?? 'Host is stopping');
    const receipt = store.submit(event);
    wake();
    return receipt;
  }

  function stop() {
    if (shutdown) return shutdown;
    stopping = true;
    clearTimeout(timer);
    shutdown = (async () => {
      await Promise.allSettled([recovering, routing, ...active.values()]);
      const receipts = await Promise.all([...live.values(), ...(router ? [router] : [])].map(retire));
      const pending = [...lifecycle.values()];
      const receipt = { cleanup: pending.length ? 'pending' : 'complete', pending, receipts, fault };
      store.saveShutdown(receipt);
      store.close();
      return receipt;
    })();
    return shutdown;
  }

  wake();
  return {
    submit,
    status(id) {
      const state = stopping ? 'stopping' : fault ? 'failed' : recoveryInProgress ? 'recovering' : 'running';
      return { daemon: state, fault, ...store.status(id) };
    },
    acknowledge(id) { store.acknowledge(id); wake(); return store.status(id); },
    stop,
  };
}

function validateEvent(event) {
  const { id, session = '$inbox', text, path = '', due = 0 } = event ?? {};
  if (typeof id !== 'string' || !idPattern.test(id) || typeof session !== 'string' || (!idPattern.test(session) && session !== '$inbox') ||
      typeof text !== 'string' || !text.trim() || text.length > 6000 || typeof path !== 'string' ||
      !Number.isSafeInteger(due) || due < 0) throw new Error('Invalid event. Supply an ID and text, with an optional session, path or due timestamp.');
  return { id, session, text, path, due };
}

async function scopedFile(root, path, allowed) {
  if (!allowed.has(path) || !path.endsWith('.md')) throw new Error('File is outside the allowed Markdown scope');
  const canonical = await realpath(resolve(root, path));
  if (relative(root, canonical) !== path) throw new Error('File scope does not allow symlinks or traversal');
  return canonical;
}

async function readBounded(path, sha256) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxFileBytes) throw new Error('Expected a bounded regular Markdown file');
    const bytes = Buffer.alloc(maxFileBytes + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const data = bytes.subarray(0, offset);
    if (offset !== stat.size || (sha256 && digest(data) !== sha256)) throw new Error('File verification failed');
    return data;
  } finally { await file.close(); }
}

async function publish(destination, bytes) {
  const temporary = join(resolve(destination, '..'), '.' + basename(destination) + '-' + randomUUID());
  try {
    const file = await open(temporary, 'wx', 0o600);
    try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
    try { await link(temporary, destination); }
    catch (error) {
      if (error.code !== 'EEXIST' || !(await readFile(destination)).equals(bytes)) throw error;
    }
    const parent = await open(resolve(destination, '..'), 'r');
    try { await parent.sync(); } finally { await parent.close(); }
  } finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
}
