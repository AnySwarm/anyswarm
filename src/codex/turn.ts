import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Agent } from '../contracts/sdk.js';
import { same } from '../contracts/commands.js';

const threadFile = '.anyswarm-codex-thread.json';

function savedThread(agent: Agent): string | undefined {
  try {
    const saved = JSON.parse(readFileSync(threadFile, 'utf8'));
    if (!same(saved.agent, agent) || typeof saved.thread !== 'string' || !saved.thread)
      throw Error('Invalid thread owner');
    return saved.thread;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

type Notice = {
  method: string;
  params: {
    threadId: string;
    turnId?: string;
    item?: { type?: string; phase?: string; text?: string };
    turn?: { id?: string; status?: string };
  };
};

type ThreadReply = {
  thread: { id: string; ephemeral?: boolean };
  sandbox: { type: string; networkAccess?: boolean };
};

async function* frames(stdout: AsyncIterable<Buffer>) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  let total = 0;
  for await (const chunk of stdout) {
    total += chunk.byteLength;
    if (total > 16 * 1024 * 1024) throw Error('Codex response too large');
    pending += decoder.decode(chunk, { stream: true });
    const lines = pending.split('\n');
    pending = lines.pop()!;
    for (const line of lines) {
      if (!line.trim()) continue;
      const record = JSON.parse(line);
      if (!record || typeof record !== 'object' || Array.isArray(record)) throw Error('Invalid Codex message');
      yield record;
    }
  }
}

interface Settings {
  binary: string;
  model?: string;
  instructions?: string;
}

/** One transport per activation. The process supervisor owns descendant cleanup
 * even on an interrupt, a parent crash or a child which refuses to close. */
export async function runTurn(agent: Agent, options: Settings, text: string): Promise<string> {
  const prior = savedThread(agent);
  const server = spawn(options.binary, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] });
  server.on('error', () => server.stdout.destroy());
  server.stdin.on('error', () => server.stdout.destroy());
  const messages = frames(server.stdout);
  const write = (value: unknown) => server.stdin.write(JSON.stringify(value) + '\n');

  async function receive() {
    for (;;) {
      const { value, done } = await messages.next();
      if (done) throw Error('Codex disconnected');
      if (value.id === undefined || !value.method) return value;
      // No model turn can grant permissions or invoke a Host port via RPC.
      const { id, method } = value;
      if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval')
        write({ id, result: { decision: 'decline' } });
      else if (method === 'item/permissions/requestApproval')
        write({ id, result: { permissions: {}, scope: 'turn' } });
      else write({ id, error: { code: -32601, message: 'Unsupported server request' } });
    }
  }

  async function rpc<T>(method: string, params: object, early?: Notice[]): Promise<T> {
    const id = randomUUID();
    write({ method, params, id });
    for (;;) {
      const record = await receive();
      if (record.id === id) {
        if (record.error || !record.result) throw Error('Codex request failed');
        return record.result;
      }
      if (early && ['item/completed', 'turn/completed', 'thread/closed'].includes(record.method))
        early.push(record);
    }
  }

  try {
    await rpc('initialize', { clientInfo: { name: 'anyswarm', version: '1' }, capabilities: { experimentalApi: false } });
    write({ method: 'initialized', params: {} });
    const session = await rpc<ThreadReply>(prior ? 'thread/resume' : 'thread/start', {
      ...(prior ? { threadId: prior, excludeTurns: true } : { ephemeral: false }),
      cwd: process.cwd(), model: options.model, developerInstructions: options.instructions,
      sandbox: 'read-only', approvalPolicy: 'never',
      config: {
        'agents.enabled': false, 'features.multi_agent': false, 'features.multi_agent_v2': false,
        'features.plugins': false, 'features.remote_plugin': false,
      },
    });
    const threadId = session.thread?.id;
    if (!threadId || typeof threadId !== 'string' || session.thread.ephemeral ||
        (prior && threadId !== prior) || session.sandbox?.type !== 'readOnly' || session.sandbox.networkAccess)
      throw Error('Unexpected Codex session');
    if (!prior) writeFileSync(threadFile, JSON.stringify({ agent, thread: threadId }), { mode: 0o600, flag: 'wx' });

    // A model can finish before the turn/start response reaches us.
    const early: Notice[] = [];
    const reply = await rpc<{ turn: { id: string } }>('turn/start', {
      threadId, input: [{ type: 'text', text, text_elements: [] }],
    }, early);
    const active = reply.turn?.id;
    if (!active || typeof active !== 'string') throw Error('Missing turn identity');
    let answer: string | undefined;
    for (let i = 0;; i++) {
      const { method, params }: Notice = i < early.length ? early[i] : await receive();
      if (params?.threadId !== threadId) continue;
      if (method === 'thread/closed') throw Error('Thread closed early');
      if (method === 'item/completed' && params.turnId === active && params.item?.type === 'agentMessage' &&
          params.item.phase !== 'commentary' && typeof params.item.text === 'string') answer = params.item.text;
      if (method === 'turn/completed' && params.turn?.id === active) {
        if (params.turn.status !== 'completed' || !answer?.trim()) throw Error('No final answer');
        return answer;
      }
    }
  } finally {
    server.stdin.end();
    await messages.return(undefined);
    server.stdout.destroy();
    server.unref();
  }
}
