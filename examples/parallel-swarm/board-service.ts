import {
  createInProcessAdapter,
  type JsonValue,
  type ServiceRegistration,
  serviceFromManifest,
} from '@anyswarm/anyswarm';
import { FindingsBoard } from './board.js';

const FINDING_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    authorId: { type: 'string' },
    topic: { type: 'string' },
    summary: { type: 'string' },
    cites: { type: 'array', items: { type: 'integer' } },
  },
  required: ['id', 'authorId', 'topic', 'summary', 'cites'],
  additionalProperties: false,
} as const;

export function createBoardRegistration(board: FindingsBoard): ServiceRegistration {
  return {
    manifest: {
      contract_version: '2',
      id: 'board',
      title: 'Shared Research Board',
      purpose: 'Publish, search, and cite findings across parallel swarm researchers.',
      provider_version: '1.0.0',
      endpoint: { transport: 'in-process' },
      capabilities: [
        {
          name: 'publish',
          operation: 'publish',
          description: 'Publish a verified finding and optionally cite prior finding IDs.',
          side_effect: 'write',
          idempotent: false,
          help: { when: 'After discovering or cross-checking a concrete fact' },
          errors: [{ code: 'NOT_FOUND', retryable: false }],
          input_schema: {
            type: 'object',
            properties: {
              topic: { type: 'string', minLength: 1, maxLength: 120 },
              summary: { type: 'string', minLength: 1, maxLength: 2000 },
              cites: { type: 'array', items: { type: 'integer', minimum: 1 }, maxItems: 8 },
            },
            required: ['topic', 'summary'],
            additionalProperties: false,
          },
          output_schema: FINDING_SCHEMA,
        },
        {
          name: 'search',
          operation: 'search',
          description: 'Search findings published on the shared board (empty returns all).',
          side_effect: 'read',
          idempotent: true,
          help: { when: 'Before publishing or during synthesis' },
          errors: [],
          input_schema: {
            type: 'object',
            properties: { query: { type: 'string', maxLength: 120 } },
            additionalProperties: false,
          },
          output_schema: {
            type: 'object',
            properties: { entries: { type: 'array', items: FINDING_SCHEMA } },
            required: ['entries'],
            additionalProperties: false,
          },
        },
      ],
    },
    adapter: createInProcessAdapter({
      invoke({ capability, input, caller, assertAuthorized }): JsonValue {
        if (capability.operation === 'publish') {
          assertAuthorized();
          const { topic, summary, cites } = input as {
            topic: string;
            summary: string;
            cites?: number[];
          };
          return board.publish(caller.agentId, topic, summary, cites) as unknown as JsonValue;
        }
        const { query } = input as { query?: string };
        return { entries: board.search(query) } as unknown as JsonValue;
      },
      exportState: () => board.exportState() as unknown as JsonValue,
    }),
  };
}

export function boardService(board: FindingsBoard) {
  return serviceFromManifest(createBoardRegistration(board))[1];
}
