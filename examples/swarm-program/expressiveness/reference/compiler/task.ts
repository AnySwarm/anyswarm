import { compilerScaffold, compilerTeamInstructions, compilerCheckerSource } from '../../compiler.js';
import { compilerInstructions } from './program.js';
/** Public live-task seed. No solution modules or verifier results are supplied
 * to members. Keep the checker in an independent evaluator directory. */
export function compilerReferenceSeed(): Record<string, string> {
  const interfaces = compilerTeamInstructions.slice(
    compilerTeamInstructions.indexOf('Public interfaces are fixed.'),
  );
  return {
    'README.md': 'Build one integer expression compiler together. Read TEAM.md and inspect current_tasks.\n',
    'TEAM.md': compilerInstructions + '\n\n' + interfaces,
    'compile.mjs': compilerScaffold,
    'current_tasks/.gitkeep': '',
  };
}
export const compilerReferenceChecker = compilerCheckerSource;
