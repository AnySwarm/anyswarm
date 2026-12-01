import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServiceReplyAdapter, type ServiceDefinition, type ServiceInterface } from '@luna-shi/anyswarm';

const execute = promisify(execFile);
const repositoryName = '^[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$';

export const ghIssuesInterface: ServiceInterface = {
  description: 'List open issues from the configured GitHub repository',
  operations: { list_issues: {
    description: 'Read issue numbers and titles in the allowed repository',
    sideEffect: 'read', idempotent: true, timeoutMs: 12_000,
    inputSchema: { type: 'object', properties: { repository: { type: 'string', pattern: repositoryName }, limit: { type: 'integer', minimum: 1, maximum: 20 } },
      required: ['repository', 'limit'], additionalProperties: false },
    outputSchema: { type: 'array', maxItems: 20, items: { type: 'object', properties: { number: { type: 'integer', minimum: 1 }, title: { type: 'string', maxLength: 1024 } },
      required: ['number', 'title'], additionalProperties: false } },
  } },
};

export function ghIssuesService({ repository, token }: { repository: string; token: string }): ServiceDefinition {
  if (!new RegExp(repositoryName).test(repository) || !token?.trim()) throw new TypeError('A GitHub repository and Host credential are required');
  return {
    interface: ghIssuesInterface, provider: 'cli',
    create: () => ({ adapter: createServiceReplyAdapter(async ({ input, signal, assertAuthorized }) => {
      const query = input as { repository: string; limit: number };
      if (query.repository.toLowerCase() !== repository.toLowerCase()) {
        return { ok: false, error: { code: 'NOT_ALLOWED', message: 'Repository is outside the allowed scope' } };
      }
      assertAuthorized();
      // The Host sends a fixed argument vector and a narrow subprocess environment.
      const { stdout } = await execute('gh', ['issue', 'list', '--repo', `github.com/${repository}`, '--limit', String(query.limit),
        '--json', 'number,title'], { env: { PATH: process.env.PATH, GH_TOKEN: token, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1',
        GH_NO_EXTENSION_UPDATE_NOTIFIER: '1' }, signal, maxBuffer: 256 * 1024 });
      // Core sanitizes unclassified subprocess errors. The adapter never returns stderr or environment.
      return { ok: true, result: JSON.parse(stdout.replaceAll(token, '[redacted]')) };
    }) }),
  };
}
