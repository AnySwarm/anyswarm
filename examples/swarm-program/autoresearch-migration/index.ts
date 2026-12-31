import { existsSync, mkdtempSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { defineMedium, defineSwarm, type AgentPort } from '@anyswarm/core/build';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { createHost } from '@anyswarm/core/run';
import { openRecord } from '@anyswarm/core/analysis';

const request = (requestId: string) => ({ requestId });
const limits = { maxMembers: 4, maxActivations: 4, maxConcurrent: 1, maxQueue: 4,
  maxSubscriptions: 0, maxRedeliveries: 0, deadlineMs: 5_000, turnMs: 2_000 } as const;

/** Values copied from the redacted C47/C52 historical summary. Null means no final run exists. */
export const historical = {
  source: 'AutoResearch.md, #387 run 02, historical summary',
  task: 'Binary Fuse Filter / FreeHand',
  candidates: [
    { id: 'C47', basedOn: 'C45', train: 56.900842, final: 57.240707, finalStatus: 'strict PASS' },
    { id: 'C52', basedOn: 'C50', train: 56.839828, final: null, finalStatus: 'not run' },
  ],
  inputs: [
    { candidate: 'C47', kind: 'counterexample', summary: '100000 distinct keys, fixed start, stride 2^22', status: 'local historical output' },
  ],
} as const;

type Candidate = typeof historical.candidates[number];
type Review = { candidate: string; reviewer: string; kind: 'counterexample'; summary: string; interpretation: string };
type Selection = { candidate: string; reason: string; officialFinal: number | null };
type State = { candidates: Candidate[]; reviews: Review[]; selection?: Selection };
type BusinessCall = { role: string; op: string; operationId: string; changeId?: string; version?: string; candidate?: string; officialFinalAtSelection?: number | null };

/** Selection is data-driven. The candidate ID is never used as a selection rule. */
export function selectByStoredTrain(candidates: readonly Candidate[]): Candidate {
  if (!candidates.length) throw new Error('no candidates');
  return [...candidates].sort((a, b) => b.train - a.train)[0];
}

const medium = defineMedium({
  name: 'autoresearch',
  operations: {
    publish: { topic: 'research', effect: 'write', description: 'Publish a historical candidate.', inputSchema: { type: 'object', properties: { candidate: { type: 'object' } }, required: ['candidate'], additionalProperties: false } },
    review: { topic: 'research', effect: 'write', description: 'Publish a redacted historical review.', inputSchema: { type: 'object', properties: { review: { type: 'object' } }, required: ['review'], additionalProperties: false } },
    read: { topic: 'research', effect: 'read', description: 'Read candidates and reviews.', inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false } },
    select: { topic: 'research', effect: 'write', description: 'Select from stored scores.', inputSchema: { type: 'object', properties: { selection: { type: 'object' } }, required: ['selection'], additionalProperties: false } },
  },
  run(tx, { subject, op, input }) {
    const state = (tx.get('state') ?? { candidates: [], reviews: [] }) as State;
    if (op === 'read') return state;
    const body = input as { candidate?: Candidate; review?: Review; selection?: Selection };
    if (op === 'publish' && body.candidate) {
      tx.put('state', { ...state, candidates: [...state.candidates, body.candidate] });
      return { ...body, change: tx.append('research', { kind: 'candidate', candidate: body.candidate.id }) };
    }
    if (op === 'review' && body.review) {
      tx.put('state', { ...state, reviews: [...state.reviews, { ...body.review, reviewer: subject }] });
      return { ...body, change: tx.append('research', { kind: 'review', candidate: body.review.candidate }) };
    }
    if (op === 'select' && body.selection) {
      tx.put('state', { ...state, selection: body.selection });
      return { ...body, change: tx.append('research', { kind: 'selection', candidate: body.selection.candidate }) };
    }
    return body;
  },
});

async function bound(port: AgentPort) {
  const binding = (await port.bindings()).find(item => item.name === 'autoresearch');
  if (!binding) throw new Error('missing autoresearch binding');
  return binding.medium;
}

export const migrationProgram = defineSwarm({
  name: 'autoresearch-program-medium-record-migration',
  async setup(env) {
    const research = await env.mount('autoresearch', { adapter: 'autoresearch', ownership: 'owned', config: {} }, request('mount'));
    const output = await env.mount('result', { adapter: 'm1.stream', ownership: 'owned', config: { topics: ['done'] } }, request('output'));
    for (const [name, profile] of [['author-c47', 'author-c47'], ['reviewer', 'reviewer'], ['author-c52', 'author-c52'], ['selector', 'selector']] as const) {
      const agent = await env.spawn({ name, profile }, request('spawn-' + name));
      await env.bind(agent, research, [{ topic: 'research', ops: ['publish', 'review', 'read', 'select'] }], { requestId: 'bind-' + name, ifVersion: 0 });
      if (profile === 'selector') await env.bind(agent, output, [{ topic: 'done', ops: ['append'] }], { requestId: 'out-' + name, ifVersion: 0 });
      await env.activate(agent, null, request('activate-' + name));
    }
    await env.finishOn({ medium: output, topic: 'done' }, request('finish'));
  },
});

export async function runMigration() {
  const calls: BusinessCall[] = [];
  let resultCall: BusinessCall | undefined;
  const executor = (profile: string) => scriptExecutor(async (port: AgentPort) => {
    if (port.cause.kind !== 'start') return;
    const m = await bound(port);
    const invoke = async (op: string, input: Parameters<AgentPort['invoke']>[2], requestId: string, candidate?: string) => {
      const result = await port.invoke(m, op, input, request(requestId));
      const value = result.value as { change?: { changeId?: string } };
      const selection = input && typeof input === 'object' && !Array.isArray(input) && 'selection' in input
        ? input.selection as { officialFinal?: number | null } : undefined;
      calls.push({ role: profile, op, operationId: result.operationId, version: result.version,
        changeId: value.change?.changeId, candidate, officialFinalAtSelection: selection?.officialFinal });
      return result;
    };
    if (profile === 'author-c47') await invoke('publish', { candidate: historical.candidates[0] }, 'publish-c47', 'C47');
    if (profile === 'author-c52') await invoke('publish', { candidate: historical.candidates[1] }, 'publish-c52', 'C52');
    if (profile === 'reviewer') await invoke('review', { review: { candidate: 'C47', kind: 'counterexample', summary: historical.inputs[0].summary, interpretation: 'local counterexample records risk and is not an official failure' } }, 'review-c47', 'C47');
    if (profile === 'selector') {
      const state = (await port.invoke(m, 'read', {}, request('read'))).value as State;
      const selected = selectByStoredTrain(state.candidates);
      // Selection happens before any final evaluation. The post-selection historical final
      // is deliberately excluded from this decision payload.
      await invoke('select', { selection: { candidate: selected.id, reason: 'highest stored train score; cancellation/not-run is not zero', officialFinal: null } }, 'select', selected.id);
      const result = await port.invoke((await port.bindings()).find(item => item.name === 'result')!.medium, 'append', { topic: 'done', data: { selected: selected.id } }, request('done'));
      const value = result.value as { change?: { changeId?: string } };
      const changeId = value.change?.changeId ?? (result.value as { changeId?: string }).changeId;
      resultCall = { role: profile, op: 'append', operationId: result.operationId, version: result.version,
        changeId, candidate: selected.id };
    }
  });
  const provider = localProvider();
  const host = createHost({ managed: { autoresearch: medium.managed }, profiles: Object.fromEntries(['author-c47', 'reviewer', 'author-c52', 'selector'].map(profile => [profile, { provider, executor: executor(profile) }])) });
  const handle = await host.start(migrationProgram, null, limits, request('run'));
  const report = await handle.result();
  const recordBytes = await handle.exportRecord();
  const record = openRecord(recordBytes);
  return { report, recordBytes, record, verdict: record.verify(), history: [...record.history()], historical, calls, resultCall };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await runMigration();
  const requestedDir = process.argv[2];
  const outputDir = requestedDir
    ? (existsSync(requestedDir) ? requestedDir : (mkdirSync(requestedDir, { recursive: true }), requestedDir))
    : mkdtempSync(join(tmpdir(), 'anyswarm-autoresearch-migration-'));
  if (readdirSync(outputDir).length > 0) throw new Error(`output directory is not empty: ${outputDir}`);
  const recordPath = join(outputDir, 'record.json');
  writeFileSync(recordPath, result.recordBytes, { mode: 0o600 });
  const evidencePath = join(outputDir, 'evidence.json');
  const resultData = result.report.result && typeof result.report.result === 'object' && !Array.isArray(result.report.result)
    ? result.report.result as { readonly changeId?: string } : undefined;
  const evidence = { schema: 1, runId: result.report.runId, resultChangeId: resultData?.changeId ?? null,
    calls: result.calls, resultCall: result.resultCall, candidates: result.historical.candidates, counterexample: result.historical.inputs[0],
    rule: 'select candidate with greatest stored train; counterexample is warning; final null remains unknown',
    recordPath, recordSha256: (await import('node:crypto')).createHash('sha256').update(result.recordBytes).digest('hex') };
  writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify({ recordPath, report: result.report, verify: result.verdict,
    evidencePath, historyFacts: result.history.length, selected: result.historical.candidates[0].id,
    c52Final: result.historical.candidates[1].final }, null, 2));
}
