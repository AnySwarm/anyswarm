import { join } from 'node:path';
import type { NativeSession, SessionOptions } from './contracts.js';
import { openTransport } from './transport.js';

/** One local Codex app-server and fresh thread per member. The existing
 * container driver assumes a private sandbox and a model gateway, so none
 * of its provider, approval or full-access overrides belong on this path. */
export async function openCodex(options: SessionOptions): Promise<NativeSession> {
  let threadId: string;
  let active: string | undefined;
  let output = '';
  let total = 0;
  let starting: any[] | undefined;
  let interrupt: ReturnType<typeof Promise.withResolvers<void>> | undefined;
  const transport = openTransport('codex', ['app-server'], {
    ...options, event(event) {
      if (event.type === 'failed') interrupt?.reject(new Error(event.error));
      options.event(event);
    },
  }, observe);

  async function rpc(method: string, params: object) {
    const reply = await transport.request({ method, params });
    if (reply.error || !reply.result) throw new Error('Codex rejected ' + method);
    return reply.result;
  }

  function observe(record: any) {
    const { id, method, params } = record;
    if (id !== undefined) {
      // Never consent to a server-initiated approval on the user's behalf.
      if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
        transport.write({ id, result: { decision: 'decline' } });
      } else if (method === 'item/permissions/requestApproval') {
        transport.write({ id, result: { permissions: {}, scope: 'turn' } });
      } else if (method) {
        transport.write({ id, error: { code: -32601, message: 'Unsupported server request' } });
      }
      return;
    }
    if (!threadId || params?.threadId !== threadId) return;
    if (method === 'thread/closed') return transport.fail('Codex thread closed unexpectedly');
    if (method === 'thread/tokenUsage/updated') {
      const next = params.tokenUsage?.total?.totalTokens;
      if (Number.isSafeInteger(next) && next > total) {
        const tokens = next - total;
        total = next;
        options.event({ type: 'usage', tokens });
      }
      return;
    }
    if (method !== 'turn/completed' && !(method === 'item/completed' && params.item?.type === 'agentMessage')) return;
    // The first item or even completion can arrive before the start reply.
    if (starting) {
      starting.push(record);
      return;
    }
    if (!active) return;
    if (method === 'item/completed') {
      if (params.turnId === active && params.item.phase !== 'commentary' && typeof params.item.text === 'string')
        output = params.item.text;
      return;
    }
    if (params.turn?.id !== active) return;
    active = undefined;
    if (!['completed', 'interrupted'].includes(params.turn.status)) return transport.fail('Codex turn failed');
    if (output && params.turn.status === 'completed') options.event({ type: 'output', text: output });
    options.event({ type: 'idle', ...(params.turn.status === 'interrupted' && { interrupted: true }) });
    interrupt?.resolve();
  }

  try {
    await rpc('initialize', { clientInfo: { name: 'anyswarm', version: '1' },
      capabilities: { experimentalApi: false, requestAttestation: false } });
    transport.write({ method: 'initialized', params: {} });
    const session = await rpc('thread/start', {
      cwd: options.cwd, model: options.model,
      config: {
        'agents.enabled': false, 'features.multi_agent': false, 'features.multi_agent_v2': false,
        'features.plugins': false, 'features.remote_plugin': false,
        'sandbox_workspace_write.writable_roots': [join(options.shared, 'shared')],
      },
    });
    if (!['readOnly', 'workspaceWrite', 'dangerFullAccess'].includes(session.sandbox?.type))
      throw new Error('Codex returned an unsupported sandbox policy. Use read-only, workspace-write or danger-full-access.');
    threadId = session.thread?.id;
    if (!threadId || typeof threadId !== 'string') throw new Error('Codex did not return a thread ID');
    options.event({ type: 'started', session: threadId });
  } catch (error) {
    await transport.stop();
    throw error;
  }

  // Order admissions and interrupts, but let stop preempt a stuck command.
  let queue = Promise.resolve();
  function ordered(operation: () => Promise<void>) {
    const next = queue.then(operation);
    queue = next.catch(() => {});
    return next;
  }

  return {
    send: message => ordered(async () => {
      const input = [{ type: 'text', text: message, text_elements: [] }];
      output = '';
      if (active) {
        const expectedTurnId = active;
        const reply = await rpc('turn/steer', { threadId, expectedTurnId, input });
        if (reply.turnId !== expectedTurnId) throw new Error('Codex did not confirm the steer target');
        return;
      }
      const early: any[] = [];
      starting = early;
      try {
        const result = await rpc('turn/start', { threadId, input });
        if (typeof result.turn?.id !== 'string' || !result.turn.id) {
          transport.fail('Codex did not return a turn ID');
          throw new Error('Codex did not return a turn ID');
        }
        active = result.turn.id;
      } finally {
        starting = undefined;
      }
      for (const record of early) observe(record);
    }),
    interrupt: () => ordered(async () => {
      if (!active) return;
      interrupt = Promise.withResolvers<void>();
      const timer = setTimeout(() => transport.fail('Codex interrupt timed out'), 30_000);
      try {
        await Promise.all([rpc('turn/interrupt', { threadId, turnId: active }), interrupt.promise]);
      } finally {
        clearTimeout(timer);
        interrupt = undefined;
      }
    }),
    stop() {
      interrupt?.reject(new Error('Codex session closed'));
      return transport.stop();
    },
  };
}
