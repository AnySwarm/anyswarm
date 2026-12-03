import { personalActions } from './actions.js';
import personal from './project.js';

const actions = personalActions(personal);
const [command, ...args] = process.argv.slice(2);
if (!command || !Object.hasOwn(actions, command)) {
  console.error('Usage: anyswarm run ./operator.ts setup|start|jobs|logs|ask|answer|approve|reject|stop-work|stop [arguments]');
  process.exitCode = 2;
} else {
  const controller = new AbortController();
  const interrupt = (signal: NodeJS.Signals) => {
    process.exitCode = signal === 'SIGINT' ? 130 : 143;
    controller.abort();
  };
  process.on('SIGINT', interrupt).on('SIGTERM', interrupt);
  try {
    const action = actions[command as keyof typeof actions]!;
    const result = await action({ args: args.join(' '), cwd: process.cwd(), signal: controller.signal });
    if (result !== undefined) console.log(JSON.stringify(result));
  } catch (error) {
    if (!controller.signal.aborted) {
      console.error(error instanceof Error ? error.message : 'Personal command failed.');
      process.exitCode = 1;
    }
  } finally {
    process.off('SIGINT', interrupt).off('SIGTERM', interrupt);
  }
}
