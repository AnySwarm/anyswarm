import type { HarnessContext } from '@anyswarm/core';
import { digest, type Inbox } from './inbox.js';

type Decision = ReturnType<Inbox['decisions']>[number];

export function personalDecisions(context: HarnessContext, inbox: Inbox, respond: (decision: Decision, answer: string | boolean, id: string) => void) {
  const cards = new Map<string, AbortController>();
  const shown = new Set<string>();
  const identity = ({ entry, kind }: Decision) => kind + '-' + digest(entry.input.id).slice(0, 16);
  const close = () => { for (const card of cards.values()) card.abort(); cards.clear(); };
  return {
    refresh() {
      if (context.signal.aborted) return;
      const decisions = inbox.decisions();
      const active = new Set(decisions.map(identity));
      for (const [id, card] of cards) if (!active.has(id)) { card.abort(); cards.delete(id); }
      for (const decision of decisions) {
        const id = identity(decision);
        if (shown.has(id)) continue;
        shown.add(id);
        if (shown.size > 4096) shown.delete(shown.values().next().value!);
        const { entry, kind } = decision;
        const selector = '#' + entry.job.thread;
        const delivery = entry.delivery!;
        const prompt = kind === 'publication' ? [
          `Approve the patch for ${selector} (${entry.job.id.slice(0, 8)})?`,
          'Changes: ' + (delivery.artifact?.summary ?? delivery.text.slice(0, 500)),
          'Reviewer: ' + (delivery.artifact?.review ?? 'This saved patch predates recorded Reviewer summaries.'),
          `/approve ${selector} or /reject ${selector} [reason]`,
        ].join('\n') : `${selector} · ${delivery.question!.slice(0, 1200)}\n/answer ${selector} <text> or @router ${selector} <text>`;
        context.emit({ kind: 'personal-decision', summary: prompt });
        if (!context.clientCapabilities.questions) continue;
        const controller = new AbortController();
        cards.set(id, controller);
        void context.askUser({ requestId: id, questionId: id, kind: kind === 'publication' ? 'confirm' : 'text', text: prompt,
          businessRef: { work: entry.job.id, issue: entry.job.thread }, timeoutMs: 3_600_000 },
        { id, signal: AbortSignal.any([controller.signal, context.signal]) }).then(answer => {
          if (!controller.signal.aborted && !context.signal.aborted) respond(decision, answer, id);
        }).catch(() => {
          // The durable decision remains available through /jobs and the same Slash Actions.
        }).finally(() => { if (cards.get(id) === controller) cards.delete(id); });
      }
    },
    close,
  };
}
