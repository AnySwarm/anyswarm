import type { NativeSession, SessionOptions } from './contracts.js';
import { openTransport } from './transport.js';

/** Each member owns one persistent Pi CLI Session. Pi resolves its own model and credentials. */
export async function openPi(options: SessionOptions): Promise<NativeSession> {
  const args = ['--mode', 'rpc'];
  if (options.model) args.push('--model', options.model);
  let lastAttemptFailed = false;
  let pendingInput: string | undefined;
  const transport = openTransport('pi', args, options, record => {
    if (record.type === 'extension_ui_request') {
      // Never implicitly consent to a worker extension's interactive request.
      if (['confirm', 'input', 'select', 'editor'].includes(record.method)) {
        transport.write({ type: 'extension_ui_response', id: record.id, cancelled: true });
      }
    } else if (record.type === 'message_start' && record.message?.role === 'user') {
      // Pi can finish an earlier generation after acknowledging a steer.
      // Only the matching user message establishes consumption of this input.
      const content = record.message.content;
      if (content === pendingInput || (Array.isArray(content) &&
          content.some(item => item?.type === 'text' && item.text === pendingInput))) pendingInput = undefined;
    } else if (record.type === 'message_end' && record.message?.role === 'assistant') {
      const { usage, content, stopReason } = record.message;
      // Pi reports usage per completed message, including retries.
      const tokens = usage?.totalTokens;
      if (Number.isSafeInteger(tokens) && tokens > 0) options.event({ type: 'usage', tokens });
      lastAttemptFailed = stopReason === 'error';
      if (pendingInput === undefined && !lastAttemptFailed && Array.isArray(content)) {
        const blocks = content.filter(item => item?.type === 'text' && typeof item.text === 'string');
        if (blocks.length) options.event({ type: 'output', text: blocks.map(item => item.text).join('\n') });
      }
    } else if (record.type === 'agent_settled') {
      // agent_end can be followed by an automatic retry, compaction or queued input.
      options.event(lastAttemptFailed && !record.aborted
        ? { type: 'failed', error: 'Pi model request failed' } : { type: 'idle', ...(record.aborted && { interrupted: true }) });
      lastAttemptFailed = false;
    }
  });

  async function command(type: string, fields = {}) {
    const reply = await transport.request({ type, ...fields });
    if (reply.type !== 'response' || reply.command !== type || reply.success !== true)
      throw new Error(`Pi rejected ${type}`);
    return reply.data;
  }
  try {
    const session = (await command('get_state'))?.sessionId;
    if (typeof session !== 'string' || !session) throw new Error('Pi did not return a session id');
    options.event({ type: 'started', session });
  } catch (error) {
    await transport.stop();
    throw error;
  }
  return {
    async send(message) {
      // Avoid running slash commands embedded in a steering message.
      const input = message.trimStart().startsWith('/') ? `User update\n${message}` : message;
      pendingInput = input;
      const result = await command('prompt', { message: input, streamingBehavior: 'steer' });
      if (result?.disposition === 'handled' && !(await command('get_state'))?.isStreaming)
        options.event({ type: 'idle' });
    },
    async interrupt() {
      // An abort on its own allows queued inputs to resume the run.
      await command('clear_queue');
      await command('abort');
    },
    stop: () => transport.stop(),
  };
}
