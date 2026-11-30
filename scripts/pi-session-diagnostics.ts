export const PI_SESSION_OUTPUT_LIMIT = 8 * 1024 * 1024;

/** Keep private stderr drained, forwarding only the bridge's bounded numeric overflow diagnostic. */
export function createPiSessionStderrReader(publish: (record: { type: 'worker_error'; message: string }) => void) {
  let pending = Buffer.alloc(0);
  let discarding = false;
  let reported = false;
  function observe(line: Buffer) {
    let value: any;
    try { value = JSON.parse(line.toString('utf8')); } catch { return; }
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== 'code,limitBytes,queuedBytes,recordBytes' ||
      value.code !== 'PI_SESSION_OUTPUT_OVERFLOW' || value.limitBytes !== PI_SESSION_OUTPUT_LIMIT ||
      !Number.isSafeInteger(value.queuedBytes) || value.queuedBytes < 0 || value.queuedBytes > PI_SESSION_OUTPUT_LIMIT ||
      !Number.isSafeInteger(value.recordBytes) || value.recordBytes <= 0 ||
      value.queuedBytes + value.recordBytes <= PI_SESSION_OUTPUT_LIMIT) return;
    reported = true;
    publish({ type: 'worker_error', message: `PI_SESSION_OUTPUT_OVERFLOW: stdout exceeds ${PI_SESSION_OUTPUT_LIMIT} bytes ` +
      `(queued=${value.queuedBytes}, record=${value.recordBytes})` });
  }
  return (chunk: Buffer) => {
    if (reported) return;
    for (let start = 0; start < chunk.length;) {
      const newline = chunk.indexOf(10, start);
      const part = chunk.subarray(start, newline < 0 ? chunk.length : newline);
      if (!discarding) {
        if (pending.length + part.length > 512) { pending = Buffer.alloc(0); discarding = true; }
        else pending = Buffer.concat([pending, part]);
      }
      if (newline < 0) return;
      if (!discarding) observe(pending);
      pending = Buffer.alloc(0);
      discarding = false;
      if (reported) return;
      start = newline + 1;
    }
  };
}
