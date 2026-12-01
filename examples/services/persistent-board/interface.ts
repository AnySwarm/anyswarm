export const boardInterface = {
  description: 'Publish and read durable findings shared by this Run.',
  operations: {
    publish: {
      description: 'Commit a finding attributed to the authenticated caller.',
      sideEffect: 'write',
      inputSchema: { type: 'object', properties: { text: { type: 'string', minLength: 1, maxLength: 10000 } },
        required: ['text'], additionalProperties: false },
    },
    list: {
      description: 'Read committed findings in publication order.',
      sideEffect: 'read',
      idempotent: true,
    },
  },
} as const;
