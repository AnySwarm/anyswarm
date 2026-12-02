import type { Harness } from '@anyswarm/core';
import { greeting } from './business.js';
import defaults from './config.js';

/** A complete finite Harness with editable business logic and no external resources. */
const harness: Harness = {
  apiVersion: 1,
  id: 'editable-typescript-example',
  lifetimes: ['task'],
  async run(context) {
    context.markRunning();
    const config = (context.configuration ?? defaults) as typeof defaults;
    const message = greeting(config.name);
    context.updateStatus({ business: { message } });
    return {
      outcome: 'completed', reason: 'greeting-created', result: { message }, artifacts: [],
      export: { status: 'complete' }, cleanup: { status: 'complete' },
    };
  },
};
export default harness;
