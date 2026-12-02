import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { observeProjectRuntime, type Harness, type JsonValue, type Runtime } from '@anyswarm/core';
import { githubProject } from './artifact.js';
import { coordinate } from './coordinator.js';
import { memberBackend, personalRuntime } from './execution.js';
import { GitHub, githubToken } from './github.js';
import { openInbox } from './inbox.js';
import { loadSettings, lockPersonalState, privateDirectory, stateDirectory } from './location.js';
import { personalActions } from './actions.js';
import { personalDecisions } from './decisions.js';
import { outbox } from './outbox.js';

const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value));

export { observe } from './daemon.js';

const personal: Harness = {
  apiVersion: 1, id: 'super', lifetimes: ['task', 'interactive'], input: true, questions: true,
  inputDescriptor: { schema: { type: 'string' }, commands: ['ask', 'answer', 'stop-work', 'approve', 'reject', '@router'],
    description: 'Use /ask #<issue> <request>, /answer <work> <text>, or @router <work> <text>.' },
  async run(context) {
    const directory = stateDirectory(context.input.cwd);
    privateDirectory(directory);
    const settings = loadSettings(directory);
    const daemon = process.env.ANYSWARM_PERSONAL_DAEMON === '1';
    const releaseLock = daemon ? undefined : lockPersonalState(directory);
    let inbox;
    try { inbox = openInbox(directory); }
    catch (error) { releaseLock?.(); throw error; }
    let runtime: Runtime | undefined;
    let source: Record<string, unknown> = { state: 'connecting' };
    let receipts: unknown;
    let observation: ReturnType<typeof observeProjectRuntime> | undefined;
    let orchestrator: ReturnType<typeof coordinate> | undefined;
    let decisions: ReturnType<typeof personalDecisions> | undefined;
    const members = new Map<string, string>();
    const pendingCleanup = new Set(inbox.get<string[]>('pendingCleanup') ?? []);
    const status = () => json({ repository: settings.repository, account: settings.account, source,
      runtime: runtime?.id, members: [...members].map(([agentId, workId]) => ({ agentId, workId })),
      cleanup: inbox.get('cleanup'), pendingCleanup: pendingCleanup.size, ...inbox.status(16) });
    let outcome: 'failed' | 'cancelled' = 'failed';
    let reason = 'PERSONAL_START_FAILED';
    try {
      const github = new GitHub(settings.repository, githubToken());
      const health = await github.inspect(context.signal);
      if (health.account.toLowerCase() !== settings.account.toLowerCase()) {
        throw new Error('GitHub is authenticated as a different account. Run anys super setup with the intended credential.');
      }
      const root = join(directory, 'runs');
      mkdirSync(root, { recursive: true, mode: 0o700 });
      const backend = personalRuntime(root, status);
      const previous = inbox.get<{ directory: string; cleanup: string }>('runtime');
      if (previous?.cleanup === 'pending') pendingCleanup.add(previous.directory);
      for (const runDirectory of pendingCleanup) {
        context.signal.throwIfAborted();
        const recovered = await backend.recover(runDirectory).catch(() =>
          ({ cleanup: 'pending', reason: 'Runtime recovery could not confirm resource cleanup.' }));
        inbox.put('cleanup', recovered);
        if (recovered.cleanup === 'complete') pendingCleanup.delete(runDirectory);
      }
      inbox.put('pendingCleanup', [...pendingCleanup]);
      runtime = await backend.create();
      const handle = runtime;
      inbox.put('runtime', { directory: join(root, handle.id), cleanup: 'pending' });
      inbox.recover();
      if (settings.publish) inbox.resumeApproved();
      source = { state: 'connected' };
      const project = githubProject(directory, github, settings);
      const delivery = outbox(inbox, github, settings.account, settings.publish);
      let nextPoll = new AbortController();
      const refresh = () => { void observation?.refresh(); decisions?.refresh(); };
      orchestrator = coordinate(inbox, memberBackend(handle, members), project, settings.publish, refresh);
      const controller = orchestrator;
      observation = observeProjectRuntime(handle, context, status, {
        capabilities: { send: { supported: false, reason: 'Submit business messages through the Personal Router.' } },
        handlers: { async stop(agentId) {
          const work = members.get(agentId);
          if (work) controller.stopWork(work);
          return handle.stop(agentId, { timeoutMs: 10_000 });
        } },
      });
      const admitMessage = (thread: number, text: string, id: string) => {
        const result = inbox.accept({ id: 'owner:' + id, thread, kind: 'issue', author: settings.account, text });
        if (result.state === 'queued') controller.dispatch();
        refresh();
        return result;
      };
      const decide = (work: string, approve: boolean, reason?: string, expectedEvent?: string) => {
        const result = inbox.decidePublication(work, approve, reason, expectedEvent);
        if (result) {
          if (approve) nextPoll.abort();
          context.emit({ kind: 'personal-publication', summary: approve ? `Publication queued for ${work}.` : `Publication rejected for ${work}.` });
          refresh();
        }
        return result && { work, publish: result.publish };
      };
      decisions = personalDecisions(context, inbox, (decision, answer, id) => {
        const { entry, kind } = decision;
        if (kind === 'publication' && typeof answer === 'boolean') decide(entry.job.id, answer, undefined, entry.input.id);
        if (kind === 'question' && typeof answer === 'string' && answer.trim() && Buffer.byteLength(answer) <= 16_384 &&
            inbox.decisions().some(item => item.kind === 'question' && item.entry.input.id === entry.input.id)) {
          admitMessage(entry.job.thread, answer, id);
        }
      });
      context.registerInput(async (raw, request) => {
        if (typeof raw !== 'string') throw new Error('Use a Personal slash command.');
        const command = /^(\/(?:ask|answer|stop-work|approve|reject)|@router)\s+(\S+)(?:\s+([\s\S]+))?$/.exec(raw.trim());
        if (!command) throw new Error('Use /ask #<issue> <request>, /answer <work> <text>, /stop-work <work>, /approve <work>, or /reject <work> [reason].');
        const [, action, target, rawText] = command;
        const text = rawText?.trim();
        const work = inbox.resolveWork(target!);
        if (action === '/stop-work') {
          if (text || !work) throw new Error('Use /stop-work with an existing work ID or Issue.');
          const stopped = controller.stopWork(work.id);
          refresh();
          return { work: work.id, stopped };
        }
        if (action === '/approve' || action === '/reject') {
          if (!work || (action === '/approve' && text) || (text && Buffer.byteLength(text) > 2048)) {
            throw new Error('Select a work awaiting publication and use a short reason only when rejecting.');
          }
          const receipt = decide(work.id, action === '/approve', text);
          if (!receipt) throw new Error('This work has no current patch awaiting a publication decision.');
          return receipt;
        }
        if (!text || Buffer.byteLength(text) > 16_384) throw new Error('Provide a short request or answer.');
        if (action === '/answer' && !work?.question) throw new Error('Select work waiting for a Router answer.');
        let thread = work?.thread;
        if (!thread && /^#[1-9][0-9]{0,14}$/.test(target!)) {
          const issue = Number(target!.slice(1));
          if (await github.issue(issue, request.signal)) thread = issue;
        }
        if (!thread) throw new Error('Select an existing Issue in the authorized GitHub repository.');
        request.signal.throwIfAborted();
        return json(admitMessage(thread, text, request.requestId));
      });
      context.markRunning();
      refresh();
      while (!context.signal.aborted) {
        try {
          source = { state: 'connected', checkedAt: await github.poll(settings, inbox, context.signal) };
        } catch (error) {
          source = { state: 'error', checkedAt: new Date().toISOString(),
            code: error instanceof Error && error.message.startsWith('GitHub returned HTTP ') ? error.message : 'GitHub source unavailable or inbox full. Check connectivity, credentials and pending work.' };
        }
        controller.dispatch();
        for (const entry of inbox.pending()) {
          if (context.signal.aborted) break;
          const before = entry.state;
          await delivery.deliver(entry, context.signal);
          if (before !== 'delivered' && entry.state === 'delivered') {
            context.emit({ kind: 'personal-reply', summary: [
              `Router · #${entry.job.thread} · ${entry.delivery!.result}`, entry.delivery!.text,
              entry.delivery!.url, entry.delivery!.comment,
            ].filter(Boolean).join(' · ') });
          }
        }
        controller.dispatch();
        refresh();
        const pollSignal = AbortSignal.any([context.signal, nextPoll.signal]);
        await pause(settings.pollMs, undefined, { signal: pollSignal }).catch(error => {
          if (!pollSignal.aborted) throw error;
        });
        nextPoll = new AbortController();
      }
      outcome = 'cancelled';
      reason = 'personal_stopped';
    } catch {
      if (context.signal.aborted) { outcome = 'cancelled'; reason = 'personal_stopped'; }
      else context.emit({ kind: 'personal-failure', code: reason });
    } finally {
      decisions?.close();
      await orchestrator?.close();
      observation?.close();
      if (runtime) {
        const result = await runtime.close({ timeoutMs: 30_000 }).catch(() => ({ cleanup: 'pending' }));
        inbox.put('runtime', { directory: join(directory, 'runs', runtime.id), cleanup: result.cleanup });
        receipts = result;
        inbox.put('cleanup', result);
        if (result.cleanup === 'pending') pendingCleanup.add(join(directory, 'runs', runtime.id));
        inbox.put('pendingCleanup', [...pendingCleanup]);
      }
      const cleanup = inbox.get<unknown>('cleanup');
      const final = status();
      inbox.close();
      releaseLock?.();
      return {
        outcome, reason, result: final, artifacts: [],
        cleanup: { status: pendingCleanup.size === 0 && (!cleanup || (cleanup as { cleanup?: string }).cleanup === 'complete') ? 'complete' : 'pending',
          receipt: json(receipts ?? cleanup ?? null) },
      };
    }
  },
};
export const slashActions = personalActions(personal);
export default personal;
