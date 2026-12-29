// IDs can contain delimiters. Frame identities include the entire scope.
export const turnKey = (row) =>
  JSON.stringify([row.agent?.run, row.agent?.id, row.agent?.generation, row.activation?.id]);
export function pairFrames(events) {
  const replies = new Map(),
    requests = new Map(),
    failures = [],
    gaps = [];
  for (const frame of events) {
    if (frame.type !== 'call' && frame.type !== 'result') continue;
    const table = frame.type === 'call' ? requests : replies;
    const key = JSON.stringify([turnKey(frame), frame.id]);
    if (table.has(key)) failures.push('duplicate-native-frame');
    if (!frame.agent?.id || !frame.activation?.id || !frame.id) gaps.push('missing-frame-identity');
    table.set(key, frame);
  }
  const calls = [];
  for (const [key, call] of requests) {
    const reply = replies.get(key);
    if (!reply) gaps.push('missing-exact-turn-result');
    else if (events.indexOf(reply) <= events.indexOf(call) || reply.seq <= call.seq)
      failures.push('reversed-reply');
    calls.push({ call, reply });
  }
  if ([...replies.keys()].some((key) => !requests.has(key))) gaps.push('orphan-result');
  return { calls, failures, gaps };
}
