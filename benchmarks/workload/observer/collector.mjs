import { createHash } from 'node:crypto';

// Structural data only. Raw frames, arguments, addresses and prompt text never
// enter this collector. A full buffer drops records, never caller work.
const fields = ['agent', 'generation', 'activation', 'call', 'op', 'status', 'count'];
export function createCollector({ capacity = 4096, clock = process.hrtime.bigint } = {}) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw Error('Invalid collector capacity');
  let attempted = 0, closed = false;
  const events = [], gaps = [];
  return {
    emit(input) {
      if (closed) throw Error('collector closed');
      const seq = ++attempted;
      if (events.length >= capacity) {
        const last = gaps.at(-1);
        if (last?.last === seq - 1) last.last = seq;
        else gaps.push({ first: seq, last: seq, reason: 'buffer-capacity' });
        return;
      }
      if (typeof input.kind !== 'string' || !/^[a-z][a-z0-9.]*$/.test(input.kind)) throw Error('Invalid event kind');
      const row = { schema: 1, run: 'controlled-run', source: 'observer', epoch: 1, seq, clock: 'host-monotonic', monoNs: clock().toString(), wallMs: null, kind: input.kind };
      for (const field of fields) if (input[field] !== undefined) row[field] = input[field];
      events.push(row);
    },
    close() {
      closed = true;
      const text = events.map(row => JSON.stringify(row)).join('\n') + (events.length ? '\n' : '');
      return { schema: 1, traffic: 'controlled', attempted, retained: events.length, dropped: attempted - events.length, events: structuredClone(events), gaps: structuredClone(gaps), flushed: true, sha256: createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) };
    },
  };
}
export function verifyCapture(capture) {
  const reasons = [];
  if (capture.schema !== 1 || !capture.flushed) reasons.push('incomplete-flush');
  let expected = 1, previous = -1n;
  for (const row of capture.events ?? []) {
    if (row.seq !== expected++) reasons.push('event-sequence');
    if (row.clock !== 'host-monotonic' || !/^\d+$/.test(row.monoNs)) reasons.push('clock');
    else {
      const now = BigInt(row.monoNs);
      if (now < previous) reasons.push('clock-order');
      previous = now;
    }
  }
  if (capture.retained !== capture.events?.length || capture.attempted !== capture.retained + capture.dropped) reasons.push('counts');
  const text = capture.events.map(row => JSON.stringify(row)).join('\n') + (capture.events.length ? '\n' : '');
  if (createHash('sha256').update(text).digest('hex') !== capture.sha256) reasons.push('digest');
  const missing = (capture.gaps ?? []).reduce((sum, gap) => sum + gap.last - gap.first + 1, 0);
  if (missing !== capture.dropped || (capture.gaps ?? []).some(g => g.first !== capture.retained + 1 || g.last !== capture.attempted)) reasons.push('gap-accounting');
  if (capture.dropped) reasons.push('dropped-events');
  return { status: reasons.length ? 'COVERAGE_GAP' : 'PASS', reasons: [...new Set(reasons)] };
}
