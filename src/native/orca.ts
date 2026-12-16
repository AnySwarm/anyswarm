import { execFile } from 'node:child_process';
import type { NativeSession, SessionOptions } from './contracts.js';

interface Receipt {
  dispatchId?: string;
  followUpOf?: string;
  messageId?: string;
  state?: string;
  delivery?: string;
  alreadySettled?: boolean;
  dispatch?: { id: string; status: string; progressNote?: string; runId?: string; taskId?: string; assigneeHandle?: string };
  lastReport?: string;
  tasks?: { id: string; result?: string }[];
  helperStopError?: string;
  helpers?: { outcome: string }[];
}

class OrcaUnavailable extends Error {}

// Preserve the launching Orca session's routing environment. A Dispatch belongs
// to the issue coordinator, not to an AnySwarm-created Bot.
function call(cwd: string, operation: string, args: string[], input?: string): Promise<Receipt> {
  return new Promise((resolve, reject) => {
    const child = execFile('orca', ['orchestration', operation, ...args, '--json'],
      { cwd, timeout: 45_000, killSignal: 'SIGKILL', maxBuffer: 2 ** 20 },
      (error, stdout) => {
        if (error?.code === 'ENOENT') return reject(new OrcaUnavailable('Orca CLI not found on PATH'));
        if (error && !child.pid) return reject(new OrcaUnavailable('Orca CLI could not start'));
        // A live worker-start can return a nonzero exit while still starting.
        let reply;
        try { reply = JSON.parse(stdout); } catch { /* command lost or old client */ }
        const knownStart = ['worker-start', 'send'].includes(operation) &&
          ['starting', 'outcome_unknown'].includes(reply?.result?.state);
        if (['worker-start', 'send'].includes(operation) && reply?.result?.dispatchId &&
            (reply.ok !== true || (error && !knownStart))) {
          return resolve({ ...reply.result, state: 'outcome_unknown' });
        }
        if (reply?.ok !== true || typeof reply.result !== 'object' || !reply.result || (error && !knownStart))
          return reject(new Error(`Orca ${operation} unconfirmed. Inspect the coordinator before retrying.`));
        resolve(reply.result);
      });
    child.stdin?.on('error', () => {}); // early refusal is reported by the command callback
    child.stdin?.end(input);
  });
}

// Recent Orca builds keep the report in the run's task record. Reading it
// does not acknowledge any inbox messages. Ignore results from other attempts.
async function workerReport(cwd: string, dispatch: NonNullable<Receipt['dispatch']>) {
  const { runId, taskId, assigneeHandle } = dispatch;
  if (!runId || !taskId || !assigneeHandle) return;
  try {
    const { tasks } = await call(cwd, 'task-list', ['--run', runId, '--full']);
    const raw = tasks?.find(task => task.id === taskId)?.result;
    if (typeof raw !== 'string') return;
    const report = JSON.parse(raw);
    if (report?.provenance === 'worker_report' && report.reportedBy === assigneeHandle &&
        typeof report.body === 'string') return report.body as string;
  } catch { /* A missing report must not change a confirmed terminal status. */ }
}

/** Orca creates the worker and starts its first turn in the same operation. */
export async function openOrca(options: SessionOptions): Promise<NativeSession> {
  const { cwd, event } = options;
  let dispatch: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  let revision = 0;
  let stopped = false;
  let closing = false;
  let sending: ReturnType<typeof send> | undefined;
  let progress: string | undefined;
  let uncertain = false;
  const reconcile = 'Orca dispatch unconfirmed. Inspect worker-list in the original coordinator and reconcile outstanding workers.';

  // Observe a single Dispatch. Reading orchestration check would acknowledge
  // unrelated replies in the issue coordinator's inbox.
  async function observe(id: string, version: number) {
    try {
      const result = await call(cwd, 'worker-show', ['--dispatch', id, '--full']);
      if (version !== revision) return;
      const status = result.dispatch;
      if (status?.id !== id) throw new Error('Invalid dispatch');
      if (typeof status.progressNote === 'string' && status.progressNote !== progress) {
        progress = status.progressNote;
        event({ type: 'output', text: progress });
      }
      if (['completed', 'failed', 'cancelled', 'stopped', 'abandoned'].includes(status.status)) {
        const report = result.lastReport ?? await workerReport(cwd, status);
        if (version !== revision) return;
        if (typeof report === 'string') event({ type: 'output', text: report });
        event(status.status === 'completed' ? { type: 'idle' } : { type: 'failed', error: 'Orca dispatch failed' });
        return;
      }
      timer = setTimeout(() => void observe(id, version), 3_000);
    } catch {
      if (version === revision) event({ type: 'failed', error: 'Orca observation failed. Check worker-show.' });
    }
  }

  async function send(message: string) {
    const result = dispatch
      ? await call(cwd, 'send', ['--to', 'dispatch:' + dispatch, '--subject', 'AnySwarm', '--body-file', '-'], message)
      : await call(cwd, 'worker-start', ['--spec-file', '-', '--worktree', 'current', '--agent', 'codex',
        ...(options.model ? ['--model', options.model] : [])], message);
    // Sending to a settled worker may create a new follow-up Dispatch.
    if (!dispatch || result.followUpOf === dispatch) {
      if (typeof result.dispatchId !== 'string' || !/^[a-zA-Z0-9._:-]+$/.test(result.dispatchId))
        throw new Error(reconcile);
      const previousSession = dispatch;
      dispatch = result.dispatchId;
      uncertain = false;
      progress = undefined;
      event({ type: 'started', session: dispatch });
      if (!['ready', 'starting'].includes(result.state ?? '')) {
        // Keep the dispatch handle for stop, but never claim admission on an uncertain start.
        throw new Error('Orca start unconfirmed. Check worker-show before retrying.');
      }
      if (previousSession && result.delivery === 'started_fresh')
        return { delivery: 'started_fresh' as const, previousSession, session: dispatch };
    } else {
      if (result.state === 'outcome_unknown' || !result.messageId || result.followUpOf || (result.dispatchId && result.dispatchId !== dispatch))
        throw new Error(reconcile);
      uncertain = false;
    }
  }

  return {
    async send(message) {
      if (closing || sending) throw new Error('Orca worker busy or closed');
      if (uncertain) throw new Error(reconcile);
      // Fence observation of the previous attempt before a follow-up can
      // allocate its replacement. A late completion must not idle the new one.
      clearTimeout(timer);
      revision++;
      // A lost response may conceal a newly allocated dispatch, even on send.
      // Neither retrying blindly nor observing the old ID resolves that ambiguity.
      uncertain = true;
      sending = send(message);
      try { return await sending; }
      catch (error) {
        if (error instanceof OrcaUnavailable) uncertain = false;
        if (uncertain) event({ type: 'failed', error: reconcile });
        throw error;
      }
      finally {
        sending = undefined;
        if (dispatch && !closing && !uncertain) void observe(dispatch, revision);
      }
    },
    async interrupt() {
      throw new Error('Orca does not guarantee turn-only interrupt. Use send or stop.');
    },
    async stop() {
      if (stopped) return;
      closing = true;
      revision++;
      clearTimeout(timer);
      // A late admission can allocate a worker or change its Dispatch id.
      if (sending) await sending.catch(() => {});
      if (dispatch) {
        const result = await call(cwd, 'worker-stop', ['--dispatch', dispatch]);
        if (result.dispatchId !== dispatch || !result.state || result.state === 'stop_unknown' ||
            result.helperStopError || result.helpers?.some(h => !['stopped', 'already_finished'].includes(h.outcome)))
          throw new Error('Orca stop unconfirmed. Check worker-show.');
        if (result.alreadySettled || ['succeeded', 'failed', 'completed'].includes(result.state)) {
          const release = await call(cwd, 'worker-release', ['--dispatch', dispatch]);
          if (release.dispatchId !== dispatch || !['released', 'already_released'].includes(release.state ?? ''))
            throw new Error('Orca release unconfirmed. Check worker-show and retry stop.');
        } else if (result.state !== 'stopped') {
          throw new Error('Orca stop unconfirmed. Check worker-show.');
        }
        dispatch = undefined;
      }
      if (uncertain) throw new Error(reconcile);
      stopped = true;
    },
  };
}
