import { join } from 'node:path';
import {
  createRuntime, createSandbox, resolveSandboxConnection, ServiceRegistry, workerImageFor, type Harness,
} from '@anyswarm/core';
import { Board } from './business.js';
import { boardService } from './index.js';

const harness: Harness = {
  apiVersion: 1,
  id: 'live-board',
  lifetimes: ['interactive'],
  input: true,
  inputDescriptor: { description: 'Commit a finding to the Board', schema: { type: 'string', minLength: 1, maxLength: 10000 } },
  async run(context) {
    const connection = resolveSandboxConnection();
    const storagePath = join(context.outputDir, 'board.sqlite');
    const services = new ServiceRegistry();
    services.register('board', boardService({ storagePath }));
    return context.runWithRuntime({
      createRuntime: () => createRuntime({
        sandbox: createSandbox({ lifecycleBaseUrl: connection.lifecycleBaseUrl, apiKey: connection.apiKey }),
        connection: { advertiseHost: connection.advertiseHost, publicUrl: connection.publicUrl },
        // This Harness publishes Host input and never spawns a model-backed Agent.
        models: { default: { provider: 'openai', model: 'unused', upstream: { url: 'http://127.0.0.1:1/v1/responses', headers: {} } } },
        profiles: { observer: { model: 'default', image: connection.image ?? workerImageFor('pi'), writable: false } },
        services, maxAgents: 1, outputDir: join(context.outputDir, 'runtime'),
      }),
      async run(runtime) {
        const unregister = context.registerAgentControls({ runtime });
        let writer: Board | undefined;
        try {
          const board = new Board(storagePath, { create: false });
          writer = board;
          context.registerInput(input => {
            if (typeof input !== 'string') throw new TypeError('Enter a text finding');
            const { id } = board.publish('run-owner', input);
            const summary = 'Committed entries ' + board.observation().count;
            context.updateStatus({ business: { summary } });
            context.emit({ kind: 'board.commit', summary: summary + ' · entry ' + id });
            return { id };
          });
          context.markRunning();
          context.updateStatus({ business: { summary: 'Committed entries ' + board.observation().count } });
          await new Promise<void>(resolve => {
            if (context.signal.aborted) resolve();
            else context.signal.addEventListener('abort', () => resolve(), { once: true });
          });
          return { committed: board.observation().count };
        } finally { writer?.close(); unregister(); }
      },
    });
  },
};
export default harness;
