import { compile } from './sdk.js';
import { context } from './tools.js';
import { agensh, type Options, type SeatState } from './agensh.js';
export type { Generation, SeatState } from './agensh.js';

export function autonomousProgram(options: Options) {
  const seats = new Map<string, SeatState>();
  const program = compile(agensh({ ...options, context, seats }), options.now);
  return { program, seats };
}
