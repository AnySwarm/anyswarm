import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRuntime, inProcessService, runInput, ServiceRegistry } from '@anyswarm/anyswarm';
import { runtimeSettings } from './fixtures/core-runtime-settings.js';
import { ownedContainers } from './fixtures/core-runtime-containers.js';
import { createServiceToolsUpstream, serviceToolCompletion } from './fixtures/pi-service-upstream.js';

for (const mode of ['direct', 'code', 'cli'] as const) {
  test(`real Worker Pi ${mode} uses Service tools with the selected local tools`, {
    skip: process.env.ANYSWARM_CORE_SERVICE_TOOLS_REAL_TEST !== '1', timeout: 150000,
  }, async t => {
    const image = process.env.ANYSWARM_CORE_TEST_IMAGE;
    assert.ok(image, 'Select the candidate Worker image');
    let commits = 0;
    const upstream = await createServiceToolsUpstream(t, (body, count) => {
      const tools = body.tools.map((tool: any) => tool.name);
      assert.deepEqual(tools.filter((name: string) => ['read', 'write', 'edit', 'bash'].includes(name)), mode === 'cli' ? ['bash'] : []);
      assert.equal(tools.includes('codemode'), mode === 'code');
      assert.ok(JSON.stringify(body).includes('You are an expert coding assistant operating inside pi'));
      assert.ok(JSON.stringify(body).includes('Use the actual Service result.'));
      if (count === 1) return { type: 'function_call', id: 'publish', call_id: 'publish', name: mode === 'code' ? 'codemode' : mode === 'cli' ? 'bash' : 'as__board__publish',
        arguments: JSON.stringify(mode === 'cli' ? { command: `printf '%s' '{"text":"controlled finding"}' | swarm service invoke board publish --stdin` } : mode === 'code' ? { code: 'text(await tools.as__board__publish({text:"controlled finding"}));' } : { text: 'controlled finding' }) };
      assert.equal(count, 2);
      assert.ok(JSON.stringify(body.input).includes('controlled finding'));
      return serviceToolCompletion;
    });
    const services = new ServiceRegistry();
    services.register('board', inProcessService({ description: 'Controlled Board', operations: { publish: {
      description: 'Publish a verified finding.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
    } } }, { publish(input, context) { commits += 1; return { text: input.text, author: context.caller.agentId }; } }));
    const outputDir = join(process.cwd(), 'experiments', `326-service-tools-${mode}-${Date.now()}`);
    await mkdir(outputDir, { recursive: true, mode: 0o700 });
    const host = process.env.ANYSWARM_CORE_TEST_ADVERTISE_HOST ?? '172.17.0.1';
    const runtime = await createRuntime({ ...runtimeSettings({
      sandbox: { lifecycleBaseUrl: process.env.ANYSWARM_CORE_TEST_LIFECYCLE_URL ?? 'http://127.0.0.1:8080/v1', apiKey: process.env.ANYSWARM_CORE_TEST_API_KEY,
        resourceLimits: { cpu: '1', memory: '1Gi' }, commandTimeoutMs: 20000 },
      isolation: { network: 'api' }, bridge: { host: '0.0.0.0', publicUrl: `http://${host}:{port}` },
      models: { default: { provider: 'controlled', model: 'k3', capabilities: { tools: true, reasoning: false, contextWindow: 8000, maxOutputTokens: 1000 },
        upstream: { url: upstream.url + '/responses', headers: {} } } },
    }), services, profiles: { worker: { image, model: 'default', writable: false, tools: mode === 'cli' ? ['bash'] : [], services: { board: ['publish'] },
      serviceToolMode: mode, addedSystemPrompt: 'Use the actual Service result.', session: { retry: { enabled: false }, compaction: { enabled: false } } } }, maxAgents: 1, outputDir });
    t.after(async () => {
      const closed = await runtime.close({ timeoutMs: 30000 });
      assert.equal(closed.cleanup, 'complete');
      assert.deepEqual(await ownedContainers(runtime.id), []);
    });
    const agent = await runtime.spawn({ requestId: 'worker', profile: 'worker' });
    const result = await runInput(runtime, agent.id, 'Publish the controlled finding through Board.', { requestId: 'publish', timeoutMs: 60000 });
    assert.equal(result.settled.outcome, 'completed');
    assert.equal(upstream.failure, undefined);
    assert.equal(upstream.requests.length, 2);
    assert.equal(commits, 1);
    const state = await runtime.session.getState(agent.id);
    assert.deepEqual(state.tools.filter(name => ['read', 'write', 'edit', 'bash'].includes(name)), mode === 'cli' ? ['bash'] : []);
    assert.ok(state.toolDirectory);
    const closed = await runtime.close({ timeoutMs: 30000 });
    assert.equal(closed.cleanup, 'complete');
    const trace = (await readFile(join(outputDir, runtime.id, 'service-calls.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(trace.filter(row => row.phase === 'settled' && row.service === 'board').length, 1);
    const evidence = (await readFile(join(outputDir, runtime.id, 'evidence.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.ok(evidence.some(row => row.type === 'service-tool-directory' && row.status === 'applied'));
    await writeFile(join(outputDir, 'acceptance.json'), JSON.stringify({ mode, runtimeId: runtime.id, agentId: agent.id, commits,
      modelRequests: upstream.requests.length, tools: state.tools, toolDirectory: state.toolDirectory, cleanup: closed.cleanup }));
  });
}
