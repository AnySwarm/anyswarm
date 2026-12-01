import { serviceFromManifest } from '@luna-shi/anyswarm';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createRuntime, createSandbox, resolveSandboxConnection, runInput, ServiceRegistry,
  workerImageFor, DEFAULT_WORKER_IMAGE, type Harness,
} from '@luna-shi/anyswarm';
import { FindingsBoard } from './board.js';
import { createBoardRegistration } from './board-service.js';

const researcherPrompt = 'Inspect the workspace. Publish concrete findings with swarm service invoke board publish. Read peer findings with swarm service invoke board search.';
const synthesizerPrompt = 'Use swarm service invoke board search to read the findings and citations. Write a concise report.md in your workspace.';
const reviewInput = 'Read the other researchers’ findings and publish a follow-up addressing a gap or disagreement. Cite the entries you relied on.';
const synthesisInput = 'Summarize the board findings and citations in report.md.';

const parallelSwarm = {
  id: 'parallel-swarm', apiVersion: 1,
  async run(context) {
    const url = process.env.ANYSWARM_MODEL_URL;
    if (!url) throw new Error('Set ANYSWARM_MODEL_URL to a streaming Responses endpoint before running.');
    const board = new FindingsBoard();
    const services = new ServiceRegistry();
    services.register(...serviceFromManifest(createBoardRegistration(board)));
    const connection = resolveSandboxConnection();
    const executor = process.env.ANYSWARM_EXECUTOR;
    if (executor !== undefined && executor !== 'pi' && executor !== 'codex') throw new Error('Select pi or codex with ANYSWARM_EXECUTOR.');
    const image = connection.image ?? (executor ? workerImageFor(executor) : DEFAULT_WORKER_IMAGE);
    const token = process.env.ANYSWARM_MODEL_TOKEN;
    const runtime = await createRuntime({
      sandbox: createSandbox(), executor, services, maxAgents: 4, outputDir: context.outputDir,
      models: { default: {
        provider: process.env.ANYSWARM_MODEL_PROVIDER ?? 'openai',
        model: process.env.ANYSWARM_MODEL_ID ?? 'gpt-5-mini',
        upstream: { url, headers: token ? { authorization: `Bearer ${token}` } : {} },
      } },
      profiles: {
        researcher: { addedSystemPrompt: researcherPrompt, model: 'default', image, writable: false,
          serviceToolMode: 'cli' as const, services: { board: ['publish', 'search'] } },
        synthesizer: { addedSystemPrompt: synthesizerPrompt, model: 'default', image, writable: true,
          serviceToolMode: 'cli' as const, services: { board: ['search'] },
          collect: { paths: ['report.md'], includeGit: false, maxBytes: 1_048_576, required: true } },
      },
    });
    const turn = { signal: context.signal, timeoutMs: 120_000 };
    let synthId: string | undefined;
    let failure: string | undefined;
    let cleanup: Awaited<ReturnType<typeof runtime.close>> | undefined;
    let unobserve: (() => void) | undefined;
    try {
      unobserve = context.registerAgentControls({ runtime });
      context.markRunning();
      const peers = await Promise.all([1, 2, 3].map(index =>
        runtime.spawn({ requestId: `spawn-r${index}`, profile: 'researcher', files: context.initial.files })));
      await Promise.all(peers.map((peer, index) =>
        runInput(runtime, peer.id, context.input.prompt, { ...turn, requestId: `research-${index + 1}` })));
      const firstRound = board.search().length;
      if (firstRound === 0) throw new Error('The first round published no findings.');
      await Promise.all(peers.map((peer, index) =>
        runInput(runtime, peer.id, reviewInput, { ...turn, requestId: `review-${index + 1}` })));
      if (board.search().length <= firstRound) throw new Error('The review round published no follow-up findings.');
      await Promise.all(peers.map(peer => runtime.stop(peer.id)));
      const synth = await runtime.spawn({ requestId: 'spawn-synthesizer', profile: 'synthesizer', files: context.initial.files });
      synthId = synth.id;
      await runInput(runtime, synth.id, synthesisInput, { ...turn, requestId: 'synthesize' });
    } catch (error) {
      failure = (error as { code?: string }).code ?? 'SWARM_FAILED';
    } finally {
      try { cleanup = await runtime.close({ timeoutMs: 60_000 }); }
      finally { unobserve?.(); }
    }
    const directory = cleanup.agents.find(agent => agent.agentId === synthId)?.artifacts.find(path => path.endsWith('/artifacts/files'));
    const file = directory && join(directory, 'report.md');
    const bytes = file ? await readFile(file).catch(() => undefined) : undefined;
    const artifact = file && bytes && bytes.toString('utf8').trim() ? {
      path: file, sha256: createHash('sha256').update(bytes).digest('hex'),
    } : undefined;
    const findings = board.search();
    return {
      outcome: context.signal.aborted ? 'cancelled' : failure || !artifact ? 'failed' : 'completed',
      reason: failure ?? (artifact ? 'report-verified' : 'report-missing'),
      result: { runtimeId: runtime.id, findings: findings.length, citedFindings: findings.filter(finding => finding.cites.length > 0).length },
      acceptance: { status: artifact ? 'verified' : 'unverified' },
      artifacts: artifact ? [artifact] : [],
      ...(synthId ? { export: { status: artifact ? 'complete' : 'failed' } } : {}),
      cleanup: { status: cleanup.cleanup, pending: cleanup.pending.map(({ id, kind, action }) => ({ id, kind, action })) },
    };
  },
} satisfies Harness;

export default parallelSwarm;
