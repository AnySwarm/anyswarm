import { createServiceReplyAdapter, type ServiceDefinition, type ServiceInterface } from '@anyswarm/core';

const record = {
  type: 'object', properties: {
    reference: { type: 'string', pattern: '^[a-f0-9]{12}$', examples: ['0123456789ab'] },
    question: { type: 'string', minLength: 1, maxLength: 140, examples: ['Which channel should receive the release?'] },
  },
  required: ['reference', 'question'], additionalProperties: false,
};
export const handoffInterface: ServiceInterface = {
  description: 'Publish a release reference and an optional client question for the next Agent.',
  operations: {
    publish: { description: 'Save the release reference and a question for clients that support channel questions.',
      usage: 'After reading release-data.txt.', inputSchema: record, outputSchema: record, idempotent: true },
    take: { description: 'Fetch the reference and question together.',
      usage: 'After the Harness supplies the preset or answered release channel.', sideEffect: 'read', outputSchema: record },
  },
};

export function createHandoff() {
  let note: { reference: string; question: string; author: string; requestId: string } | undefined;
  let read: { reader: string; requestId: string } | undefined;
  const service: ServiceDefinition = {
    interface: handoffInterface, provider: 'in-process',
    create: () => ({ adapter: createServiceReplyAdapter(({ capability, input, caller, envelope, assertAuthorized }) => {
        assertAuthorized();
        if (capability.operation === 'publish') {
          const { reference, question } = input as { reference: string; question: string };
          if (note && (note.reference !== reference || note.question !== question || note.author !== caller.agentId)) {
            return { ok: false, error: { code: 'CONFLICT', message: 'Handoff already published' } };
          }
          note ??= { reference, question, author: caller.agentId, requestId: envelope.operation_id };
        } else {
          if (!note) return { ok: false, error: { code: 'NO_HANDOFF', message: 'Wait for the publisher turn' } };
          read ??= { reader: caller.agentId, requestId: envelope.operation_id };
        }
        return { ok: true, result: { reference: note.reference, question: note.question } };
    }) }),
  };
  return { service, evidence: () => ({ note, read }) };
}
