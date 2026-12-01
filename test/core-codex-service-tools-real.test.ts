import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRuntime, inProcessService, runInput, ServiceRegistry } from '@anyswarm/anyswarm';
import { runtimeSettings } from './fixtures/core-runtime-settings.js';
import { ownedContainers } from './fixtures/core-runtime-containers.js';
import { createServiceToolsUpstream, serviceToolCompletion } from './fixtures/pi-service-upstream.js';

for (const mode of ['cli'] as const) {
  test(`real Worker Codex ${mode} calls the authenticated Bridge through the Service CLI`, {
    skip: process.env.ANYSWARM_CODEX_SERVICE_TOOLS_REAL_TEST !== '1', timeout: 150000,
  }, async t => {
    const image = process.env.ANYSWARM_CORE_TEST_IMAGE;
    assert.ok(image, 'Select the candidate Worker image');
    let commits = 0;
    let agentId: string;
    const upstream = await createServiceToolsUpstream(t, (body, count) => {
      const tools = body.tools.map((tool: any) => tool.name);
      assert.ok(tools.includes('exec_command'));
      assert.equal(tools.some((name: string) => name.startsWith('as__')), false);
      assert.ok(JSON.stringify(body).includes('Use the actual Service result.'));
      if (count === 1) return { type: 'function_call', id: 'fc_publish', call_id: 'publish', name: 'exec_command',
        arguments: JSON.stringify({ cmd: `printf '%s' '{"text":"controlled finding"}' | swarm service invoke board publish --stdin --request-id codex-publish`, yield_time_ms: 10000, max_output_tokens: 2048 }) };
      assert.equal(count, 2);
      const output = body.input.find((item: any) => item.type === 'function_call_output' && item.call_id === 'publish')?.output;
      assert.equal(typeof output, 'string');
      assert.match(output, /Process exited with code 0/);
      const reply = JSON.parse(output.slice(output.indexOf('Output:\n') + 'Output:\n'.length).trim());
      assert.equal(reply.ok, true);
      assert.deepEqual(reply.result, { text: 'controlled finding', author: agentId });
      assert.equal(reply.meta.operationId, 'codex-publish');
      return serviceToolCompletion;
    });
    const services = new ServiceRegistry();
    services.register('board', inProcessService({ description: 'Controlled Board', operations: { publish: {
      description: 'Publish a verified finding.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
    } } }, { publish(input, context) { commits += 1; return { text: input.text, author: context.caller.agentId }; } }));
    const outputDir = join(process.cwd(), 'experiments', `326-codex-service-tools-${mode}-${Date.now()}`);
    await mkdir(outputDir, { recursive: true, mode: 0o700 });
    const host = process.env.ANYSWARM_CORE_TEST_ADVERTISE_HOST ?? '172.17.0.1';
    const runtime = await createRuntime({ ...runtimeSettings({
      executor: 'codex', sandbox: { lifecycleBaseUrl: process.env.ANYSWARM_CORE_TEST_LIFECYCLE_URL ?? 'http://127.0.0.1:8080/v1', apiKey: process.env.ANYSWARM_CORE_TEST_API_KEY,
        resourceLimits: { cpu: '1', memory: '1Gi' }, commandTimeoutMs: 20000 },
      isolation: { network: 'api' }, bridge: { host: '0.0.0.0', publicUrl: `http://${host}:{port}` },
      models: { default: { provider: 'openai', model: 'gpt-5.4', capabilities: { tools: true, reasoning: true, contextWindow: 8000, maxOutputTokens: 1000 },
        upstream: { url: upstream.url + '/responses', headers: {} } } },
    }), services, profiles: { worker: { image, model: 'default', writable: false, services: { board: ['publish'] },
      serviceToolMode: mode, addedSystemPrompt: 'Use the actual Service result.' } }, maxAgents: 1, outputDir });
    t.after(async () => {
      const closed = await runtime.close({ timeoutMs: 30000 });
      assert.equal(closed.cleanup, 'complete');
      assert.deepEqual(await ownedContainers(runtime.id), []);
    });
    const agent = await runtime.spawn({ requestId: 'worker', profile: 'worker' });
    agentId = agent.id;
    const result = await runInput(runtime, agent.id, 'Publish the controlled finding through Board.', { requestId: 'publish', timeoutMs: 60000 });
    assert.equal(result.settled.outcome, 'completed');
    assert.equal(upstream.failure, undefined);
    assert.equal(upstream.requests.length, 2);
    assert.equal(commits, 1);
    const closed = await runtime.close({ timeoutMs: 30000 });
    assert.equal(closed.cleanup, 'complete');
    const trace = (await readFile(join(outputDir, runtime.id, 'service-calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(trace.filter(row => row.phase === 'settled' && row.service === 'board').length, 1);
    await writeFile(join(outputDir, 'acceptance.json'), JSON.stringify({ mode, executor: 'codex', version: '0.172.0', image, runtimeId: runtime.id, agentId: agent.id, commits,
      modelRequests: upstream.requests.length, cleanup: closed.cleanup }));
  });
}
