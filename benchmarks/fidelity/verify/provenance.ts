import type { Captured } from '../process.ts';
import { isObject, identity, type Vector } from '../model.ts';

/** Derived only from captured observations. Preserve original indices in the
 * private manifest. Public reports receive counts, never session or actor IDs. */
export function provenance(sample: Captured, vector: Vector) {
  const runs = (sample.records ?? []).map((encoded) => {
    const r = JSON.parse(encoded);
    const facts = r.facts as {
      kind: string;
      seq: number;
      subject?: { id: string; generation: number };
      actorId?: string;
      data: unknown;
    }[];
    return {
      run: r.runId,
      limits: r.limits,
      execution: r.report.execution,
      outcome: r.report.outcome,
      resources: r.report.resources,
      members: facts
        .filter((f) => f.kind === 'agent.ready')
        .map((f) => ({ id: f.subject!.id, generation: f.subject!.generation })),
      grants: facts
        .filter((f) => f.kind === 'binding.changed')
        .map((f) => ({ at: f.seq, subject: f.subject?.id, policy: f.data })),
      turns: facts
        .filter((f) => f.kind === 'activation.dispatched')
        .map((f) => ({ at: f.seq, activation: f.subject!.id, actor: f.actorId })),
      releases: facts
        .filter((f) => f.kind === 'resource.released')
        .map((f) => ({ at: f.seq, subject: f.subject!.id })),
    };
  });
  const clients = new Set<string>(),
    tools = new Set<string>(),
    models = new Set<string>(),
    images = new Set<string>();
  const inputs = new Set<string>(),
    threads = new Set<string>();
  function scan(v: unknown) {
    if (Array.isArray(v)) {
      for (const item of v) scan(item);
      return;
    }
    if (!isObject(v)) return;
    if (v.type === 'session' && typeof v.backend === 'string' && typeof v.sessionId === 'string') {
      clients.add(v.backend);
      threads.add(v.sessionId);
    }
    if (typeof v.model === 'string' && (v.input || v.backend || v.messages)) models.add(v.model);
    if (v.type === 'input' && Array.isArray(v.tools)) {
      inputs.add(identity([v.agent ?? null, v.activation ?? null, v.prompt ?? null, v.tools]));
      for (const t of v.tools) if (isObject(t) && typeof t.name === 'string') tools.add(t.name);
    }
    for (const [k, child] of Object.entries(v)) {
      if ((k === 'imageId' || k === 'image') && typeof child === 'string' && /^sha256:[0-9a-f]{64}$/.test(child))
        images.add(child);
      if (typeof child === 'object') scan(child);
    }
  }
  scan(sample.raw);
  return {
    status: sample.blocked
      ? 'BLOCKED'
      : sample.failed
        ? 'FAIL'
        : sample.inconclusive
          ? 'INCONCLUSIVE'
          : 'observed',
    component: vector.component ?? null,
    dependencies: vector.requires ?? [],
    runs,
    native: {
      clients: [...clients].sort(),
      models: [...models].sort(),
      tools: [...tools].sort(),
      threads: [...threads],
      inputs: [...inputs],
      images: [...images].sort(),
    },
    raw: identity(sample.raw),
  };
}
