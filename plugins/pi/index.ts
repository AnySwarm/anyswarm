import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { type Static, StringEnum, Type } from '@earendil-works/pi-ai';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';

const parameters = Type.Object({
  action: StringEnum(['start', 'create', 'spawn', 'list', 'inspect', 'send', 'interrupt', 'stop', 'close'] as const),
  run: Type.Optional(Type.String({ pattern: '^[a-f0-9]{24}$' })),
  member: Type.Optional(Type.String({ pattern: '^a[1-9][0-9]{0,8}$' })),
  text: Type.Optional(Type.String({ description: 'Goal for start/create. Message for send or spawn.' })),
  count: Type.Optional(Type.Integer({ minimum: 1, maximum: 32 })),
  workspace: Type.Optional(StringEnum(['shared', 'worktree'] as const)),
  maxAgents: Type.Optional(Type.Integer({ minimum: 1, maximum: 32 })),
  timeMs: Type.Optional(Type.Integer({ minimum: 1 })),
  maxTokens: Type.Optional(Type.Integer({ minimum: 1 })),
  requestId: Type.Optional(Type.String({ description: 'Reuse only for an identical mutation within a run.' })),
});

// The gallery package installs Core beside the extension. A checkout uses the CLI on PATH.
function packagedCli() {
  const local = createRequire(import.meta.url);
  try {
    const core = local.resolve('@anyswarm/core');
    if (core.replaceAll('\\', '/').includes('/node_modules/@anyswarm/core/')) {
      return resolve(dirname(core), '../../scripts/anyswarm.js');
    }
  } catch { /* Standalone source installation. */ }
}

export default function (pi: ExtensionAPI) {
  if (process.env.ANYSWARM_MEMBER) return;

  const cli = packagedCli();

  async function invoke(ctx: ExtensionContext, input: Static<typeof parameters>, signal?: AbortSignal) {
    const args = ['swarm', input.action];
    if (input.action === 'start' || input.action === 'create') {
      args.push('--backend', 'pi');
      if (ctx.model) args.push('--model', ctx.model.provider + '/' + ctx.model.id + ':' + pi.getThinkingLevel());
    }
    if (input.member) args.push('--member', input.member);
    if (input.workspace) args.push('--workspace', input.workspace);
    if (input.count !== undefined) args.push('--agents', String(input.count));
    if (input.maxAgents !== undefined) args.push('--max-agents', String(input.maxAgents));
    if (input.maxTokens !== undefined) args.push('--max-tokens', String(input.maxTokens));
    if (input.timeMs !== undefined) args.push('--time', input.timeMs + 'ms');
    if (input.requestId) args.push('--request-id', input.requestId);
    args.push('--');
    if (input.run) args.push(input.run);
    if (input.text !== undefined) args.push(input.text);
    const result = await pi.exec(cli ? process.execPath : 'anyswarm', cli ? [cli, ...args] : args, { cwd: ctx.cwd, signal, timeout: 65_000 });
    if (result.code !== 0 || result.killed) throw new Error(result.stderr.trim() ||
      'AnySwarm request unconfirmed. Check PATH and run anyswarm swarm list before retrying.');
    return JSON.parse(result.stdout);
  }

  type Snapshot = {
    run: string; status: string; tokens: number; backend: string;
    members?: { id: string; status: string; tokens: number; outcome?: string }[];
  };

  function display(ctx: ExtensionContext, snapshot: Snapshot) {
    const { run, status, members, tokens } = snapshot;
    const failures = members?.filter(m => m.status === 'failed').length;
    const count = members ? members.length + ' peers · ' + failures + ' failed · ' : '';
    const summary = (status === 'unreachable' ? 'unreachable (last recorded)' : status) + ' · ' + count + tokens + ' tokens';
    ctx.ui?.setStatus('anyswarm', 'Swarm snapshot ' + run.slice(0, 6) + ' · ' + summary + ' · /swarm-status');
    return [run + ' · ' + summary, ...(members ?? []).map(m =>
      [m.id, m.status, m.outcome, m.tokens + ' tokens'].filter(Boolean).join(' · '))].join('\n');
  }

  pi.registerCommand('swarm-status', {
    description: 'Refresh the latest active Pi swarm or inspect a specific run. Usage /swarm-status [run]',
    async handler(text, ctx) {
      let run = text.trim();
      if (run && !/^[a-f0-9]{24}$/.test(run)) return ctx.ui.notify('Usage /swarm-status [run]', 'warning');
      try {
        let others: Snapshot[] = [];
        if (!run) {
          const { runs } = await invoke(ctx, { action: 'list' }) as { runs: Snapshot[] };
          const local = runs.filter(r => r.backend === 'pi');
          const active = local.filter(r => r.status !== 'closed');
          const selected = active[0] ?? local[0];
          if (!selected) {
            ctx.ui.setStatus('anyswarm', undefined);
            return ctx.ui.notify('No Pi swarms in this project.', 'info');
          }
          run = selected.run;
          others = active.slice(1);
        }
        const snapshot = await invoke(ctx, { action: 'list', run });
        const lines = others.map(r => r.run + ' · ' + r.status + ' · ' + r.tokens + ' tokens');
        ctx.ui.notify([display(ctx, snapshot), ...lines].join('\n'), 'info');
      } catch {
        ctx.ui.setStatus('anyswarm', 'Swarm · unavailable');
        ctx.ui.notify('Cannot refresh Swarm. Check anyswarm swarm list in this project.', 'error');
      }
    },
  });

  pi.registerCommand('swarm', {
    description: 'Start two background Pi peers in the current worktree. Usage /swarm <goal>',
    async handler(text, ctx) {
      if (!text.trim()) return ctx.ui.notify('Usage /swarm <goal>', 'warning');
      const snapshot = await invoke(ctx, { action: 'start', text });
      const { run } = snapshot;
      display(ctx, snapshot);
      pi.sendMessage({ customType: 'anyswarm', content: 'Started AnySwarm run ' + run + ' · /swarm-status to refresh', display: true });
    },
  });
  pi.registerTool({
    name: 'anyswarm',
    label: 'AnySwarm',
    description: 'Control background Pi peers for an explicit swarm request. Select free (shared exploration), repair (reproduce then assign one writer), compare (separate worktrees) or review (distinct no-edit checks) as described in the swarm skill. Start launches two by default, create starts empty. Shared peers edit live files and use the current model. Use run to list progress or spawn, send, interrupt, stop, inspect or close. Send without member updates all. Close when finished.',
    parameters,
    async execute(_id, input, signal, _update, ctx) {
      const details = await invoke(ctx, input, signal);
      if (details.run && details.members) display(ctx, details);
      return { content: [{ type: 'text', text: JSON.stringify(details) }], details };
    },
  });
}
