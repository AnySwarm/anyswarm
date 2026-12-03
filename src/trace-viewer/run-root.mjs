import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** The shared default; a Harness can still select a private fallback outside its input. */
export function defaultRunRoot(env = process.env, home = homedir()) {
  return resolve(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'anyswarm', 'runs');
}
