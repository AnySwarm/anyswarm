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

/** Load with pi -e /path/to/plugins/pi/index.ts and put anyswarm and pi on PATH. */
export default function (pi: ExtensionAPI) {
  if (process.env.ANYSWARM_MEMBER) return;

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
    const result = await pi.exec('anyswarm', args, { cwd: ctx.cwd, signal, timeout: 65_000 });
    if (result.code !== 0 || result.killed) throw new Error(result.stderr.trim() ||
      'AnySwarm request unconfirmed. Check PATH and run anyswarm swarm list before retrying.');
    return JSON.parse(result.stdout);
  }

  pi.registerCommand('swarm', {
    description: 'Start two background Pi peers in the current worktree. Usage /swarm <goal>',
    async handler(text, ctx) {
      if (!text.trim()) return ctx.ui.notify('Usage /swarm <goal>', 'warning');
      const { run } = await invoke(ctx, { action: 'start', text });
      pi.sendMessage({ customType: 'anyswarm', content: 'Started AnySwarm run ' + run, display: true });
    },
  });
  pi.registerTool({
    name: 'anyswarm',
    label: 'AnySwarm',
    description: 'Control background Pi peers for an explicit swarm request. Select free (shared exploration), repair (reproduce then assign one writer), compare (separate worktrees) or review (distinct no-edit checks) as described in the swarm skill. Start launches two by default, create starts empty. Shared peers edit live files and use the current model. Use run to list progress or spawn, send, interrupt, stop, inspect or close. Send without member updates all. Close when finished.',
    parameters,
    async execute(_id, input, signal, _update, ctx) {
      const details = await invoke(ctx, input, signal);
      return { content: [{ type: 'text', text: JSON.stringify(details) }], details };
    },
  });
}
