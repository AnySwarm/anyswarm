import { pathToFileURL } from 'node:url';
import { runSingle } from './single.js';
import { runBoard } from './board.js';
import { runLegion } from './legion.js';
import { runCompiler } from './compiler.js';
import { runAgensh } from './agensh.js';
import { runScaleMAS } from './scalemas.js';
import { runResearch } from './research.js';
import { runTeams } from './teams.js';
import { runClaimPolicies } from './claims.js';
export { runSingle, runBoard, runLegion, runCompiler, runAgensh, runScaleMAS, runResearch, runTeams, runClaimPolicies };

/** No model credentials are read. Every Agent decision in this runner is a trusted script. */
export async function runExamples() {
  const examples = {
    single: () => runSingle('one input'), board: () => runBoard(),
    legionWithoutBoard: () => runLegion({ withBoard: false }),
    legionWithBoard: () => runLegion({ withBoard: true }),
    compiler: () => runCompiler(), agensh: () => runAgensh(), scalemas: () => runScaleMAS(),
    researchOne: () => runResearch([2001]), researchAgreement: () => runResearch([2001, 2001]),
    researchConflict: () => runResearch([2001, 1999]), teams: () => runTeams(),
  };
  const summaries = [];
  for (const [name, run] of Object.entries(examples)) {
    const result = await run();
    summaries.push({ name, outcome: result.report.outcome, execution: result.report.execution,
      resources: result.report.resources, verdict: result.verdict,
      activations: result.facts.filter(f => f.kind === 'activation.dispatched').length });
  }
  const policies = await runClaimPolicies();
  return { mode: 'deterministic', examples: summaries,
    claims: policies.map(p => ({ policy: p.policy, first: p.first, afterReady: p.afterReady })) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await runExamples(), null, 2)); }
  catch (error) { console.error(error instanceof Error ? error.message : 'Example failed'); process.exitCode = 1; }
}
