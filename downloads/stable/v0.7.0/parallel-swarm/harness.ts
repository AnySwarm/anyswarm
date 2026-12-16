import {
  createRuntime, createSandbox, projectConfiguration, ProjectPreflightError, runInput, ServiceRegistry,
  type Harness,
} from '@anyswarm/core';
import { FindingsBoard } from './board.js';
import { boardService } from './board-service.js';
import type { ParallelSwarmConfig } from './config.js';
import { checkReportExport, type ReportCheck } from './report.js';

const researcherPrompt = 'Investigate the user\'s question in the captured local repository. Publish concrete findings with swarm service invoke board publish. Each finding needs evidence: relative path, 1-based startLine/endLine, and an exact short excerpt (1–40 lines, at most 4096 bytes; omit the final newline). Distinguish facts, inferences and unverified questions in the summary. Do not modify source files or invent a defect. Read peer findings with swarm service invoke board search.';
const synthesizerPrompt = 'Use swarm service invoke board search to read the research and reviews. Answer the user\'s question in report.md: give conclusions, relative source paths and line numbers, finding IDs, disagreements and unverified items. Separate facts from inference. The host checks the Board\'s source locations and the report export; it does not establish that your conclusions are correct. Do not modify other project files.';
const researchFocuses = ['Entry points, configuration and how to run the relevant behavior.', 'Core modules, data flow and dependencies relevant to the question.', 'Existing tests, observable guarantees and checks still needed.'];
const reviewInput = 'Read the other researchers\' first-round findings. Check their source evidence and publish at least one NEW follow-up addressing a gap, disagreement or corroboration relevant to the user\'s question. Include your own exact source evidence and cite at least one first-round finding by ANOTHER author in cites. A first-round publication does not count as this review.';
const synthesisInput = 'Read the Board, integrate the research and cross-author reviews, and write report.md for the task below. Cite source paths, line numbers and finding IDs; mark anything not verified.';

const parallelSwarm = {
  id: 'parallel-swarm', apiVersion: 1,
  async run(context) {
    const config = await projectConfiguration<ParallelSwarmConfig>(context, () => import('./config.js'));
    const { image, model = 'default', turnTimeoutMs = 120_000, closeTimeoutMs = 60_000 } = config;
    if (!image || ![turnTimeoutMs, closeTimeoutMs].every(ms => Number.isSafeInteger(ms) && ms > 0 && ms <= 2_147_483_647)) {
      throw new ProjectPreflightError('INVALID_RUN_CONFIGURATION', 'Parallel Swarm needs an image and finite positive turn/close time limits.');
    }
    const board = new FindingsBoard(context.initial.files);
    const services = new ServiceRegistry();
    services.register('board', boardService(board), { toolMode: 'cli' });
    let unobserve: (() => void) | undefined;
    let synthId: string | undefined;
    let researchChecked = false;
    let reviewChecked = false;
    const checks: { report: ReportCheck; finalized?: ReportCheck } = {
      report: { status: 'not-run', reason: 'SYNTHESIZER_NOT_STARTED' },
    };
    try {
      const result = await context.runWithRuntime({
        closeTimeoutMs,
        createRuntime: () => createRuntime({
          sandbox: createSandbox(config.sandbox), connection: config.connection, executor: config.executor,
          models: config.models, filePolicy: config.filePolicy, services, maxAgents: 4, outputDir: context.outputDir,
          profiles: {
            researcher: { addedSystemPrompt: researcherPrompt, model, image, writable: false,
              services: { board: ['publish', 'search'] } },
            synthesizer: { addedSystemPrompt: synthesizerPrompt, model, image, writable: true,
              services: { board: ['search'] },
              collect: { paths: ['report.md'], includeGit: false, maxBytes: 1_048_576, required: true } },
          },
        }),
        async run(runtime) {
          unobserve = context.registerAgentControls({ runtime });
          context.markRunning();
          const turn = { signal: context.signal, timeoutMs: turnTimeoutMs };
          context.signal.throwIfAborted();
          const peers = await Promise.all(researchFocuses.map((_, index) =>
            runtime.spawn({ requestId: `spawn-r${index + 1}`, profile: 'researcher', files: context.initial.files })));
          board.beginResearch(peers.map(peer => peer.id));
          await Promise.all(peers.map((peer, index) => runInput(runtime, peer.id,
            `${context.input.prompt}\n\nYour focus: ${researchFocuses[index]}\nPublish at least one source-backed finding.`,
            { ...turn, requestId: `research-${index + 1}` })));
          board.beginReview();
          researchChecked = true;
          await Promise.all(peers.map((peer, index) => runInput(runtime, peer.id, reviewInput,
            { ...turn, requestId: `review-${index + 1}` })));
          board.finishReview();
          reviewChecked = true;
          await Promise.all(peers.map(peer => runtime.stop(peer.id, { timeoutMs: closeTimeoutMs })));
          context.signal.throwIfAborted();
          const synth = await runtime.spawn({ requestId: 'spawn-synthesizer', profile: 'synthesizer', files: context.initial.files });
          synthId = synth.id;
          checks.report = { status: 'pending', reason: 'REPORT_EXPORT_PENDING' };
          await runInput(runtime, synth.id, `${synthesisInput}\n\n${context.input.prompt}`, { ...turn, requestId: 'synthesize' });
          return { synthesizerId: synthId, contributions: board.contributions() };
        },
        // A failed report check is business evidence, not a thrown cleanup error.
        afterClose: async receipt => { checks.report = await checkReportExport(receipt, synthId, context.initial.files); },
        detail: () => {
          // Keep the final projection stable if a post-close read outlives its wait.
          checks.finalized = { ...checks.report };
          return { board: board.exportState(), report: checks.finalized };
        },
      });
      const report = checks.finalized!;
      const reportFailed = report.status === 'unverified';
      return {
        ...result,
        ...(result.outcome === 'completed' && reportFailed ? { outcome: 'failed' as const, reason: report.reason } : {}),
        acceptance: {
          status: researchChecked && reviewChecked && report.status === 'verified' ? 'verified' : report.status === 'pending' ? 'pending' : 'unverified',
          scope: 'participant-contributions, cross-author-reviews, Board-source-references, report-export',
          research: researchChecked ? 'verified' : 'unverified', review: reviewChecked ? 'verified' : 'unverified',
          sourceReferences: board.search().length ? 'verified' : 'not-run', report: { ...report }, semanticCorrectness: 'not-run',
        },
        artifacts: [...result.artifacts, ...(report.status === 'verified' ? [{ agentId: synthId!, kind: 'report', ...report }] : [])],
        ...(synthId ? { export: { ...result.export, status: result.export?.status === 'pending' || report.status === 'pending'
          ? 'pending' as const : report.status === 'verified' ? 'complete' as const : 'failed' as const } } : {}),
      };
    } finally {
      unobserve?.();
    }
  },
} satisfies Harness;

export default parallelSwarm;
