import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgenshPrompts } from '../../../../examples/swarm-program/expressiveness/reference/agensh/instructions.js';
import { deployAgensh, type AgenshDeploymentResult } from './deploy.js';
function reply(response: ServerResponse, index: number, value: Record<string, string> | string) {
  const final = typeof value === 'string',
    item = final
      ? {
          type: 'message',
          id: 'message-' + index,
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: value, annotations: [] }],
        }
      : {
          type: 'function_call',
          id: 'function-' + index,
          call_id: 'call-' + index,
          name: value.type === 'RETIRE' ? 'retire' : 'board_write',
          arguments: JSON.stringify(value.type === 'RETIRE' ? { reason: value.content } : value),
          status: 'completed',
        },
    result = {
      id: 'response-' + index,
      object: 'response',
      created_at: 1,
      model: 'native-test',
      status: 'completed',
      output: [item],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    };
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of [
    { type: 'response.created', response: { ...result, status: 'in_progress', output: [] } },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: { ...item, status: 'in_progress', ...(final ? { content: [] } : { arguments: '' }) },
    },
    ...(final
      ? [{ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: value }]
      : []),
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: result },
  ])
    response.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
  response.end();
}
/** Real clients and services, scripted Responses only. A compressed logical
 * hour checks four-seat overlap, self-retirement, new identity/native state,
 * ordinary-turn resumption, phase notices, frozen head and complete cleanup. */
export async function rehearseAgensh(options: {
  directory: string;
  image: string;
  archiveSha256: string;
  workerSource?: string;
  taskDirectory?: string;
  prompts?: AgenshPrompts;
  brief?: string;
}): Promise<AgenshDeploymentResult> {
  const initial = new Set<string>(),
    requests: Array<{ account: string; body: unknown }> = [],
    stages = new Map<string, number>(),
    barrier = Promise.withResolvers<void>();
  let retired = '';
  const failures: string[] = [];
  const provider = createServer(async (request, response) => {
    try {
      let text = '';
      for await (const chunk of request) text += chunk;
      const body = JSON.parse(text) as { input: unknown },
        account =
          JSON.stringify(body).match(/Your account is @([a-z0-9-]+)/)?.[1] ??
          JSON.stringify(body).match(/You are (team-worker[1-4](?:-s[a-f0-9]+)?)/)?.[1];
      if (!account) throw Error('Native input omitted the account identity');
      requests.push({ account, body });
      if (requests.length > 200) throw Error('Controlled request count exceeded');
      const stage = stages.get(account) ?? 0;
      stages.set(account, stage + 1);
      if (stage === 0 && !account.includes('-s')) {
        initial.add(account);
        retired ||= account;
        if (initial.size === 4) barrier.resolve();
        await barrier.promise;
      }
      reply(
        response,
        requests.length,
        stage % 2 === 0
          ? {
              type: account === retired && stage === 0 ? 'RETIRE' : 'FACT',
              content:
                account === retired && stage === 0
                  ? 'Public checkpoint complete; replace this context.'
                  : 'Observed controlled local action ' + stage,
            }
          : 'done',
      );
    } catch (error) {
      failures.push(error instanceof Error ? error.message : 'Controlled provider error');
      if (!response.headersSent) response.writeHead(400);
      response.end();
    }
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const timer = setTimeout(() => barrier.resolve(), 20_000);
  try {
    const command = options.workerSource
      ? {
          command: '/usr/bin/node',
          args: ['--input-type=module', '-e', await readFile(options.workerSource, 'utf8')],
        }
      : undefined;
    const result = await deployAgensh({
      directory: options.directory,
      image: options.image,
      archiveSha256: options.archiveSha256,
      model: 'native-test',
      effort: 'medium',
      traffic: 'controlled',
      upstream: 'http://127.0.0.1:' + (provider.address() as AddressInfo).port + '/v1/responses',
      headers: {},
      brief:
        options.brief ??
        'Exercise public collaboration with actual local evidence; retire after a useful public checkpoint.',
      task: options.prompts ? 'jgm__pandoc.5caad90' : 'controlled-lifecycle',
      prompts: options.prompts,
      seed: options.taskDirectory ? 'task-documents' : 'empty',
      taskDirectory: options.taskDirectory,
      command,
      durationMs: 3600000,
      clockSpeed: 120,
      staggerMs: 0,
      tickMs: 20,
    });
    await writeFile(join(options.directory, 'controlled-requests.json'), JSON.stringify({ requests, failures }), {
      mode: 0o600,
    });
    const sessions = result.run.events.filter((event) => event.type === 'session'),
      replacement = result.run.events.filter((event) => event.kind === 'member.replaced');
    if (
      initial.size !== 4 ||
      replacement.length !== 1 ||
      sessions.filter((event) => event.resumed === false).length !== 5 ||
      !sessions.some((event) => event.resumed === true) ||
      result.run.errors.length ||
      result.resources.forced.length ||
      !result.resources.servicesRemoved ||
      result.resources.absent.length !== 5 ||
      failures.length
    )
      throw Error('Controlled Agensh rehearsal assertions failed; inspect private evidence');
    return result;
  } finally {
    clearTimeout(timer);
    barrier.resolve();
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [directory, image, archiveSha256, workerSource] = process.argv.slice(2);
  if (!directory || !image || !archiveSha256)
    throw Error('Usage: rehearse.js DIRECTORY IMAGE ARCHIVE_SHA256 [COMPILED_WORKER_JS]');
  const result = await rehearseAgensh({ directory: resolve(directory), image, archiveSha256, workerSource });
  process.stdout.write(
    JSON.stringify({
      traffic: result.run.traffic,
      outcome: result.run.report.outcome,
      resources: result.run.report.resources,
      errors: result.run.errors,
      head: result.scoring.head,
      archiveSha256: result.scoring.sha256,
      workers: result.resources.absent.length,
      servicesRemoved: result.resources.servicesRemoved,
    }) + '\n',
  );
}
