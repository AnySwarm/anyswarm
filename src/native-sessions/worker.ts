import type { NativeInput, NativeReply } from '../contracts/session.js';
import type { Json } from '../contracts/sdk.js';
import { JsonLines, object, StateStore, validate, type Emit } from './common.js';
import { codexTurn } from './codex.js';
import { piTurn } from './pi.js';
import { acpTurn } from './acp.js';

const lines = new JsonLines(process.stdin);
const emit: Emit = frame => { process.stdout.write(JSON.stringify(frame) + '\n'); };

try {
  const input = await lines.next() as unknown as NativeInput;
  validate(input);
  const store = new StateStore(input);
  let protocolFailed = false;
  const invoke = async (id: string, name: string, args: Json): Promise<NativeReply> => {
    try {
      if (protocolFailed) throw Error('INVALID');
      emit({ type: 'call', id, name, arguments: args });
      const result = object(await lines.next());
      if (result.type !== 'result' || result.id !== id || typeof result.ok !== 'boolean' ||
          (result.ok && !Object.hasOwn(result, 'value')) ||
          (!result.ok && typeof result.code !== 'string')) throw Error('INVALID');
      return result as unknown as NativeReply;
    } catch (error) { protocolFailed = true; throw error; }
  };
  const driver = { codex: codexTurn, pi: piTurn, dsh: acpTurn, freehand: acpTurn }[input.settings.backend];
  if (!driver) throw Error('UNAVAILABLE');
  const result = await driver(input, store, invoke, emit);
  if (protocolFailed) throw Error('INVALID');
  emit({ type: 'final', text: result });
} catch (error) {
  const message = error instanceof Error ? error.message : '';
  emit({ type: 'event', name: 'native.failure', data: {
    code: ['INVALID', 'CONFLICT', 'DENIED', 'FULL', 'UNSUPPORTED', 'PI_PROFILE_MISSING', 'MISSING_LOGIN', 'GATEWAY_PROVIDER_MISMATCH'].includes(message) ? message : 'UNAVAILABLE',
  } });
  process.exitCode = 1;
} finally {
  lines.close();
  process.stdin.destroy();
}
