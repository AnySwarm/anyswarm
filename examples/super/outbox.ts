import { GitHubApiError, type GitHub } from './github.js';
import type { Delivery, Entry, Inbox } from './inbox.js';

export function outbox(inbox: Inbox, github: Pick<GitHub, 'repository' | 'reconcile' | 'writeBranch' | 'writeCommit' | 'writePull' | 'findReply' | 'writeReply'>, account: string, canPublish: boolean) {
  function write(entry: Entry, update: Partial<Delivery>, state: Entry['state'] = 'prepared', problem?: string) {
    return inbox.setDelivery(entry, { ...entry.delivery!, ...update }, state, problem);
  }
  async function publish(entry: Entry, signal: AbortSignal) {
    const authorized = canPublish || entry.delivery!.ownerApproved;
    if (!authorized && entry.delivery!.publish === 'queued') {
      write(entry, { publish: 'approval' });
      return;
    }
    const branch = entry.delivery!.branch ?? entry.job.branch ?? 'anyswarm/personal-' + entry.job.id;
    const steps = ['branch', 'commit', 'pull'] as const;
    const previousStep = entry.delivery!.checkpoint;
    const from = previousStep ? steps.indexOf(previousStep) : 0;
    for (let index = from; index < steps.length; index++) {
      signal.throwIfAborted();
      const step = steps[index]!;
      if (step === 'branch' && entry.job.branch && !previousStep) continue;
      if (step === 'commit' && entry.delivery!.commit && !previousStep) continue;
      if (step === 'pull' && entry.job.pull && previousStep !== 'pull') {
        write(entry, { publish: 'confirmed', pull: entry.job.pull,
          url: `https://github.com/${github.repository}/pull/${entry.job.pull}` });
        return;
      }
      const checking = step === previousStep;
      if (!checking && !authorized) {
        write(entry, { publish: 'approval' });
        return;
      }
      if (!checking && !write(entry, { branch, checkpoint: step, publish: 'sending' })) return;
      try {
        const receipt = checking ? await github.reconcile(step, entry, signal)
          : step === 'branch' ? await github.writeBranch(branch, entry.delivery!.artifact!.base, signal)
          : step === 'commit' ? await github.writeCommit(entry, signal)
          : await github.writePull(entry, signal);
        if (!receipt) {
          write(entry, { publish: 'unknown' }, 'unknown', `github_${step}_needs_reconciliation`);
          return;
        }
        // Checkpoint stays durable until the next step is recorded.
        if (step === 'branch' && 'object' in receipt) write(entry, { branchConfirmed: true });
        if (step === 'commit' && 'object' in receipt) write(entry, { commit: receipt.object.sha });
        if (step === 'pull' && 'number' in receipt) {
          write(entry, { publish: 'confirmed', pull: receipt.number, url: receipt.html_url });
        }
      } catch (error) {
        if (!checking && error instanceof GitHubApiError && error.permissionDenied) {
          write(entry, { publish: 'approval' }, 'prepared', 'github_publish_permission_required');
          return;
        }
        write(entry, { publish: 'unknown' }, 'unknown', `github_${step}_needs_reconciliation`);
        return;
      }
    }
  }

  async function deliver(entry: Entry, signal: AbortSignal) {
    const current = entry.delivery!;
    if (current.publish === 'queued' || current.publish === 'sending' || current.publish === 'unknown') {
      await publish(entry, signal);
      if (entry.delivery!.publish === 'unknown') return;
    }
    if (entry.delivery!.publish === 'approval' && entry.delivery!.originalComment) {
      write(entry, { reply: 'confirmed', comment: entry.delivery!.originalComment }, 'delivered');
      return;
    }
    signal.throwIfAborted();
    const replyState = entry.delivery!.reply;
    if (replyState === 'confirmed') return;
    try {
      const previous = await github.findReply(entry, account, signal);
      if (previous) {
        write(entry, { reply: 'confirmed', comment: previous }, 'delivered');
        return;
      }
      if (replyState !== 'queued') {
        write(entry, { reply: 'unknown' }, 'unknown', 'github_reply_needs_reconciliation');
        return;
      }
      if (!write(entry, { reply: 'sending' })) return;
      const comment = await github.writeReply(entry, signal);
      write(entry, { comment, reply: 'confirmed' }, 'delivered');
    } catch (error) {
      if (replyState === 'queued' && error instanceof GitHubApiError && error.permissionDenied) {
        write(entry, { reply: 'queued' }, 'prepared', 'github_reply_permission_required');
        return;
      }
      const wasSent = entry.delivery!.reply !== 'queued';
      write(entry, wasSent ? { reply: 'unknown' } : {}, wasSent ? 'unknown' : 'prepared',
        wasSent ? 'github_reply_needs_reconciliation' : 'github_reply_read_failed');
    }
  }
  return { deliver };
}
