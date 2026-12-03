import { once } from 'node:events';
import { createServer } from 'node:http';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { checkBudget, frontierBudget, modelFromEnvironment } from '../examples/autoresearch/config.js';
import { test } from 'node:test';
import { checkModelRoute } from '../examples/autoresearch/prepare.js';
import { frontierFinalEvaluation, frontierTrainEvaluation } from '../examples/autoresearch/demo.js';
import { digest, FrontierRun, frontierSubmission } from '../examples/autoresearch/frontiercs2.js';

test('FrontierCS-2 receives a deterministic tar containing only payload/solution.patch', async () => {
  const patch = Buffer.from('diff --git a/include/a.h b/include/a.h\n');
  const archive = frontierSubmission(patch);
  assert.equal(archive.subarray(0, 100).toString().replace(/\0.*$/s, ''), 'payload/solution.patch');
  assert.equal(Number.parseInt(archive.subarray(124, 135).toString(), 8), patch.length);
  assert.deepEqual(archive.subarray(512, 512 + patch.length), patch);
  assert.deepEqual(archive, frontierSubmission(patch));
  assert.throws(() => frontierSubmission(Buffer.alloc(1024 * 1024)), /submission limit/);
});

test('FrontierCS-2 construction failure scores zero even without a rejection field', () => {
  assert.equal(frontierTrainEvaluation({ raw_score: 0, score_unbounded: 0 }).valid, false);
  assert.equal(frontierTrainEvaluation({ raw_score: 35.2, rejected: true }).valid, false);
  assert.equal(frontierTrainEvaluation({ raw_score: 35.2 }).valid, true);
});

test('FrontierCS-2 reports judge validity, score, target and reference independently', () => {
  function verdict(summary: string, score: number, targetScore?: number) {
    return frontierFinalEvaluation({
      record: '/pumpkin/run',
      submission: { payload: { digest: 'sha256:payload', size: 2048 }, finalized: true },
      verdict: { kind: 'returned', result: { values: [
        { name: 'summary', value: summary }, { name: 'score', value: score },
        { name: 'beats_reference', value: Number(summary === 'strict PASS') },
      ] } },
      usage: null,
      driver: null,
    }, targetScore);
  }

  const low = verdict('valid; below the reference', 30);
  assert.equal(low.status, 'valid');
  assert.equal(low.score, 30);
  assert.equal(low.meetsObjective, null);
  assert.deepEqual(low.evidence, { record: '/pumpkin/run', payload: { digest: 'sha256:payload', size: 2048 },
    summary: 'valid; below the reference', beatsReference: false });
  assert.equal(verdict('valid; below the reference', 30, 25).meetsObjective, true);
  assert.equal(verdict('strict PASS', 50, 60).meetsObjective, false);
  assert.equal(verdict('invalid candidate: bad patch', 0).status, 'rejected');
  assert.equal(verdict('judge infrastructure failure', 0).status, 'unknown');
  assert.equal(verdict('judge infrastructure failure', 0).score, null);
});

test('FrontierCS-2 holds the next train until Pumpkin has torn down the scored job', { timeout: 8000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'frontier-train-teardown-'));
  const id = '20261203-141555-d13a2aee';
  const record = join(folder, id);
  const log = join(record, 'log.jsonl');
  const statusChecked = join(folder, 'status-checked');
  const originalPath = process.env.PATH;
  t.after(async () => {
    process.env.PATH = originalPath;
    await rm(folder, { recursive: true, force: true });
  });
  process.env.PATH = folder + ':' + originalPath;
  await mkdir(record);
  await writeFile(join(folder, 'docker'), `#!/bin/sh
if [ "$6" = status ]; then
  printf checked > "${statusChecked}"
  printf '%s\n' '{"kind":"status","job":0,"state":"completed","returned":{"raw_score":50}}'
else
  cat >/dev/null
  printf '%s\n' '{"kind":"call","job":0}'
fi
`, { mode: 0o700 });

  const bytes = frontierSubmission(Buffer.from('patch bytes'));
  const payload = { digest: 'sha256:' + digest(bytes), size: bytes.byteLength };
  await writeFile(log, JSON.stringify({ actions: [{ kind: 'start_call', grant: 'train', job: 0, payload }] }) + '\n');
  const run = new FrontierRun({ source: folder, cache: folder, config: '', dockerContext: 'default' }, folder);
  run.id = id;
  run.container = 'container';
  const admitted: number[] = [];
  const signal = AbortSignal.timeout(5000);
  let settled = false;
  const train = run.train(bytes, signal, job => admitted.push(job)).finally(() => { settled = true; });
  // The fake judge already reports the score. Hold the official teardown receipt.
  while (!await readFile(statusChecked).then(() => true, () => false)) {
    await delay(10, undefined, { signal });
  }
  await delay(150);
  assert.deepEqual(admitted, [0]);
  assert.equal(settled, false);
  await appendFile(log, JSON.stringify({ event: { kind: 'call_torn_down', job: 0 } }) + '\n');
  assert.deepEqual(await train, { job: 0, returned: { raw_score: 50 }, payload });
});

test('FrontierCS-2 shares a user-selected two-peer train and model budget', () => {
  assert.deepEqual(frontierBudget(), { workers: 4, workMs: 720_000, maxEvaluations: 8 });
  assert.deepEqual(frontierBudget({ workers: 2, workMs: 720_000, maxEvaluations: 4, maxModelRequests: 128 }),
    { workers: 2, workMs: 720_000, maxEvaluations: 4, maxModelRequests: 128 });
  assert.equal(checkBudget({ workers: 1, workMs: 10_000, maxEvaluations: 1, maxModelRequests: 2 }).maxModelRequests, 2);
});

test('model preflight distinguishes invalid configuration, route reachability and HEAD denial', async t => {
  let status = 405;
  const probes: Array<{ method?: string; url?: string; authorization?: string }> = [];
  const server = createServer((request, response) => {
    probes.push({ method: request.method, url: request.url, authorization: request.headers.authorization });
    response.writeHead(status, status === 302 ? { location: '/elsewhere' } : {});
    response.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { if (server.listening) server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const env = { ANYSWARM_MODEL_URL: 'not-a-url', ANYSWARM_MODEL_PROVIDER: 'user-provider',
    ANYSWARM_MODEL_ID: 'user-model', ANYSWARM_MODEL_TOKEN: '' };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const signal = AbortSignal.timeout(8000);
  const summarize = (checks: Awaited<ReturnType<typeof checkModelRoute>>) => checks.map(({ name, ok }) => [name, ok]);
  assert.deepEqual(summarize(await checkModelRoute(modelFromEnvironment(), 'pi', signal)), [['model-config', false]]);
  assert.equal(probes.length, 0);

  process.env.ANYSWARM_MODEL_URL = base + '/v1/responses';
  assert.deepEqual(summarize(await checkModelRoute(modelFromEnvironment(), 'pi', signal)), [['model-config', true], ['model-http', true]]);
  assert.deepEqual(probes, [{ method: 'HEAD', url: '/v1/responses', authorization: undefined }]);

  status = 401;
  process.env.ANYSWARM_MODEL_TOKEN = 'configured-test-token';
  const checks = await checkModelRoute(modelFromEnvironment(), 'pi', signal);
  assert.deepEqual(summarize(checks), [['model-config', true], ['model-http', false]]);
  assert.equal(probes[1].authorization, 'Bearer configured-test-token');
  assert.match(checks[1].detail, /HTTP 401/);
  assert.doesNotMatch(checks[1].detail, /configured-test-token/);

  status = 302;
  assert.deepEqual(summarize(await checkModelRoute(modelFromEnvironment(), 'pi', signal)), [['model-config', true], ['model-http', false]]);
  assert.equal(probes.length, 3);
  const closed = once(server, 'close');
  server.close();
  await closed;
  assert.deepEqual(summarize(await checkModelRoute(modelFromEnvironment(), 'pi', signal)), [['model-config', true], ['model-http', false]]);
});
