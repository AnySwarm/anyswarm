import {
  createInProcessAdapter,
  type JsonValue,
  type ServiceRegistration,
  serviceFromManifest,
} from '@anyswarm/core';
import { FindingsBoard, type SourceReference } from './board.js';

const EVIDENCE_SCHEMA = {
  type: 'array', minItems: 1, maxItems: 8,
  items: {
    type: 'object',
    properties: {
      path: { type: 'string', minLength: 1 },
      startLine: { type: 'integer', minimum: 1 },
      endLine: { type: 'integer', minimum: 1 },
      excerpt: { type: 'string', minLength: 1, maxLength: 4096 },
    },
    required: ['path', 'startLine', 'endLine', 'excerpt'], additionalProperties: false,
  },
} as const;

const FINDING_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    authorId: { type: 'string' },
    round: { type: 'string', enum: ['research', 'review'] },
    topic: { type: 'string' },
    summary: { type: 'string' },
    evidence: EVIDENCE_SCHEMA,
    cites: { type: 'array', items: { type: 'integer' } },
  },
  required: ['id', 'authorId', 'round', 'topic', 'summary', 'evidence', 'cites'],
  additionalProperties: false,
} as const;

export function createBoardRegistration(board: FindingsBoard): ServiceRegistration {
  return {
    manifest: {
      contract_version: '2',
      id: 'board',
      title: 'Shared Research Board',
      purpose: 'Publish, search, and cite findings across parallel swarm researchers.',
      provider_version: '2.0.0',
      endpoint: { transport: 'in-process' },
      capabilities: [
        {
          name: 'publish',
          operation: 'publish',
          description: 'Publish a finding with exact source references. During review, cite another researcher\'s first-round finding. Source locations are checked; conclusions are not.',
          side_effect: 'write',
          idempotent: false,
          help: { when: 'After discovering or cross-checking a concrete fact' },
          errors: ['NOT_FOUND', 'INVALID_EVIDENCE', 'INVALID_FINDING', 'REVIEW_REQUIRED', 'BOARD_CLOSED', 'NOT_RESEARCHER']
            .map(code => ({ code, retryable: false })),
          input_schema: {
            type: 'object',
            properties: {
              topic: { type: 'string', minLength: 1, maxLength: 120 },
              summary: { type: 'string', minLength: 1, maxLength: 2000 },
              evidence: EVIDENCE_SCHEMA,
              cites: { type: 'array', items: { type: 'integer', minimum: 1 }, maxItems: 8, uniqueItems: true },
            },
            required: ['topic', 'summary', 'evidence'],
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
          const { topic, summary, evidence, cites } = input as unknown as {
            topic: string;
            summary: string;
            evidence: SourceReference[];
            cites?: number[];
          };
          return board.publish(caller.agentId, topic, summary, evidence, cites) as unknown as JsonValue;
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
