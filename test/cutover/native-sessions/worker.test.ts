import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import type { NativeInput, NativeOutput } from '../../../src/contracts/session.js';
import { validateSettings } from '../../../src/sessions/turn.js';

const worker = fileURLToPath(new URL('../../../src/native-sessions/worker.js', import.meta.url));

function fixture(t: TestContext, mode = 'normal') {
  const root = mkdtempSync(join(tmpdir(), 'native-session-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const project = join(root, 'project');
  mkdirSync(home);
  mkdirSync(project);
  const binary = join(root, 'codex');
  const log = join(root, 'requests.jsonl');
  writeFileSync(log, '');
  writeFileSync(binary, '#!' + process.execPath + '\n' + `
    const {createInterface}=require('node:readline');
    const {appendFileSync}=require('node:fs');
    const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');
    let thread,turn,toolRequest;
    const input=createInterface({input:process.stdin});
    input.on('line',line=>{
      const m=JSON.parse(line);
      if(m.method){
        appendFileSync(${JSON.stringify(log)},JSON.stringify({method:m.method,params:m.params})+'\\n');
        if(m.method==='initialize')send({id:m.id,result:{}});
        if(m.method==='thread/start'||m.method==='thread/resume'){
          thread=m.params.threadId||'thread-one';
          send({id:m.id,result:{thread:{id:${JSON.stringify(mode)}==='wrong-owner'&&m.method==='thread/resume'?'other':thread,ephemeral:false},sandbox:{type:'readOnly',networkAccess:false}}});
        }
        if(m.method==='turn/start'){
          turn='turn-'+m.id;
          toolRequest='call-'+m.id;
          send({id:m.id,result:{turn:{id:turn}}});
          if(${JSON.stringify(mode)}==='hang')return;
          if(${JSON.stringify(mode)}==='approval'){send({id:toolRequest,method:'item/commandExecution/requestApproval',params:{threadId:thread,turnId:turn,itemId:'command',command:'unexpected-command'}});return;}
          send({id:toolRequest,method:'item/tool/call',params:{threadId:${JSON.stringify(mode)}==='wrong-thread'?'other':thread,turnId:turn,callId:'logical-call',tool:'board_read',arguments:{limit:1}}});
        }
      } else if(m.id===toolRequest) {
        appendFileSync(${JSON.stringify(log)},JSON.stringify({toolResult:m.result,error:m.error})+'\\n');
        if(${JSON.stringify(mode)}==='command')send({method:'item/completed',params:{threadId:thread,turnId:turn,item:{
          type:'commandExecution',id:'cmd-id',command:'python3 job.py claim parser',status:'failed',exitCode:1,aggregatedOutput:'not-collected'}}});
        send({method:'item/completed',params:{threadId:thread,turnId:turn,item:{type:'agentMessage',phase:'final_answer',text:'{"method":"stop"}'}}});
        send({method:'turn/completed',params:{threadId:thread,turn:{id:turn,status:${JSON.stringify(mode)}==='interrupted'?'interrupted':'completed'}}});
      }
    });
  `, { mode: 0o700 });
  const base: NativeInput = {
    type: 'start',
    self: { kind: 'agent', id: 'member', run: 'run', generation: 1 },
    activation: { kind: 'activation', id: 'first', run: 'run', generation: 1 },
    prompt: 'Read your board.',
    tools: [{ name: 'board_read', description: 'Read board', inputSchema: { type: 'object' } }],
    settings: { backend: 'codex', model: 'test-model', effort: 'medium',
      baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'temporary-secret', workspace: 'tools-only', binary },
  };
  return { root, home, project, binary, log, base };
}

async function turn(f: ReturnType<typeof fixture>, input: NativeInput, options: { denied?: boolean; corruptReply?: boolean; shared?: boolean } = {}) {
  const child = spawn(process.execPath, [worker], {
    cwd: f.project, env: { HOME: f.home, PATH: process.env.PATH, ANYSWARM_SHARED_CWD: options.shared ? '1' : undefined }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const frames: NativeOutput[] = [];
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', value => { stderr += value; });
  const done = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  const watchdog = setTimeout(() => child.kill('SIGTERM'), 8_000);
  watchdog.unref();
  child.stdin.write(JSON.stringify(input) + '\n');
  for await (const line of createInterface({ input: child.stdout })) {
    const frame = JSON.parse(line) as NativeOutput;
    frames.push(frame);
    if (frame.type === 'call') child.stdin.write(JSON.stringify({
      type: 'result', id: options.corruptReply ? 'wrong-request' : frame.id,
      ...(options.denied ? { ok: false, code: 'DENIED' } : { ok: true, value: { text: 'hello' } }),
    }) + '\n');
  }
  const code = await done;
  clearTimeout(watchdog);
  return { code, frames, stderr };
}

function piSettings(directory: string, module: string) {
  return {
    backend: 'pi', model: 'test-model', effort: 'medium', workspace: 'tools-only', module,
    piProfile: { directory, provider: 'private-test' },
  } as const;
}

test('Pi account selection requires a trusted built-in local worker and one unambiguous route', () => {
  const profile = piSettings('/trusted', '/sdk.js');
  assert.throws(() => validateSettings(profile, false), { code: 'UNSUPPORTED' });
  assert.throws(() => validateSettings(profile, true, true), { code: 'UNSUPPORTED' });
  assert.throws(() => validateSettings(piSettings('relative', '/sdk.js'), false, true), { code: 'INVALID' });
  assert.throws(() => validateSettings({ ...profile, apiKey: 'test', baseUrl: 'https://example.org' }, false, true),
    { code: 'INVALID' });
});

test('Pi rejects missing declarations before a default SDK model or stored login can be used', async t => {
  const f = fixture(t);
  const sdk = join(f.root, 'fallback.mjs');
  writeFileSync(sdk, `
    export const ModelRuntime = { async create() {
      return {
        getError() {}, checkAuth() { return { type: 'api_key' } },
        getModel() { return { provider: 'openai', id: 'gpt-4o', baseUrl: 'https://api.openai.com/v1' } }
      };
    }};
    export const SessionManager = { create() { throw Error('CONFLICT') } };
  `);
  writeFileSync(join(f.root, 'auth.json'), JSON.stringify({ openai: { type: 'api_key', key: 'synthetic-login' } }));
  const settings = validateSettings({ ...piSettings(f.root, sdk), model: 'gpt-4o',
    piProfile: { directory: f.root, provider: 'openai' } }, false, true);
  const input: NativeInput = { ...f.base, settings: { ...settings, backend: 'pi' } };
  const missing = async () => {
    const result = await turn(f, input);
    assert.equal(result.code, 1);
    assert.equal(result.stderr, '');
    assert.deepEqual(result.frames, [{ type: 'event', name: 'native.failure', data: { code: 'PI_PROFILE_MISSING' } }]);
  };
  for (const providers of [{}, { openai: { models: [] } }, { openai: { models: [{ id: 'other' }] } },
    { openai: { models: [{ id: 'gpt-4o' }] } },
    { openai: { baseUrl: 'https://private.invalid/v1', models: [{ id: 'gpt-4o' }] } }]) {
    writeFileSync(join(f.root, 'models.json'), JSON.stringify({ providers }));
    await missing();
  }
  delete input.settings.piProfile;
  assert.throws(() => validateSettings(input.settings, false, true), { code: 'PI_PROFILE_MISSING' });
  await missing();
});

function profileSdk(f: ReturnType<typeof fixture>, endpoint: 'declared' | 'changed' | 'missing' = 'declared') {
  const sdk = join(f.root, 'pi.mjs');
  writeFileSync(sdk, `
    import { readFileSync, writeFileSync } from 'node:fs';
    export const ModelRuntime = { async create({modelsPath, authPath, allowModelNetwork}) {
      if (allowModelNetwork || authPath !== ${JSON.stringify(join(f.root, 'auth.json'))}) throw Error();
      const config = JSON.parse(readFileSync(modelsPath, 'utf8'));
      return {
        getError() {},
        getModel(provider, id) { return { provider, id, baseUrl: config.providers[provider].baseUrl } },
        checkAuth(provider) { return config.providers[provider].apiKey ? {type:'api_key'} : undefined },
      };
    }};
    export const SessionManager = {create(){return {appendMessage(message){
      writeFileSync(${JSON.stringify(f.log)}, JSON.stringify(message));
    }}}};
    export const SettingsManager = {inMemory(){return {}}};
    export function createExtensionRuntime(){return {}}
    export async function createAgentSession(o) {
      let emit;
      // Mutate the same object returned by getModel, keeping provider and ID intact.
      const endpoint = ${JSON.stringify(endpoint)};
      if (endpoint === 'changed') o.model.baseUrl = 'https://other.invalid/v1';
      if (endpoint === 'missing') delete o.model.baseUrl;
      o.sessionManager.appendMessage({ role:'assistant', stopReason:'error',
        errorMessage:'401 synthetic-api-key', content:[{ text:'synthetic-actor' }], details:'auth-echo' });
      return {session:{
        sessionId:'thread', sessionFile:o.agentDir+'/sessions/t.jsonl', model:o.model, thinkingLevel:o.thinkingLevel,
        subscribe(fn){emit=fn; return ()=>{}}, dispose(){},
        async prompt(){
          if (endpoint !== 'declared') throw Error('DENIED');
          emit({type:'message_end',message:{role:'assistant',stopReason:'stop'}});
        },
        getLastAssistantText(){return 'ok'}
      }};
    }
  `);
  return sdk;
}

for (const endpoint of ['changed', 'missing'] as const) {
  test('Pi rejects a ' + endpoint + ' session endpoint before saving or prompting', async t => {
    const f = fixture(t);
    const settings = validateSettings(piSettings(f.root, profileSdk(f, endpoint)), false, true);
    writeFileSync(join(f.root, 'models.json'), JSON.stringify({ providers: { 'private-test': {
      apiKey: 'synthetic-api-key', baseUrl: 'https://private.invalid/v1', models: [{ id: 'test-model' }],
    } } }));
    const result = await turn(f, { ...f.base, settings: { ...settings, backend: 'pi' } });
    assert.equal(result.code, 1);
    assert.equal(result.stderr, '');
    assert.deepEqual(result.frames, [{ type: 'event', name: 'native.failure', data: { code: 'CONFLICT' } }]);
    assert(!readdirSync(f.home, { recursive: true, encoding: 'utf8' }).some(path => path.endsWith('state.json')));
  });
}

test('Pi worker resolves the selected SDK profile, fails closed and keeps credentials out of frames', async t => {
  const f = fixture(t);
  const settings = validateSettings(piSettings(f.root, profileSdk(f)), false, true);
  const input: NativeInput = { ...f.base, settings: { ...settings, backend: 'pi' } };
  const check = async (code: string) => {
    const result = await turn(f, input);
    assert.equal(result.code, 1);
    assert.deepEqual(result.frames, [{ type: 'event', name: 'native.failure', data: { code } }]);
    assert.equal(result.stderr, '');
  };
  await check('PI_PROFILE_MISSING');
  const save = (apiKey?: string) => writeFileSync(join(f.root, 'models.json'), JSON.stringify({
    providers: { 'private-test': { apiKey, baseUrl: 'https://private.invalid/v1', models: [{ id: 'test-model' }] } },
  }));
  save();
  await check('MISSING_LOGIN');
  save('synthetic-api-key');
  const result = await turn(f, input);
  assert.equal(result.code, 0);
  assert(!JSON.stringify({ input, result }).includes('synthetic-api-key'));
  assert.deepEqual(JSON.parse(readFileSync(f.log, 'utf8')), {
    role: 'assistant', stopReason: 'error', content: [], errorMessage: 'UNAVAILABLE',
  });
  input.settings.piProfile = { directory: f.root, provider: 'another' };
  await check('CONFLICT');
});

for (const status of [200, 401]) test('installed Pi SDK sends provider headers and protects credentials on HTTP ' + status,
  { skip: !process.env.ANYSWARM_TEST_PI_MODULE }, async t => {
    const f = fixture(t);
    let received = 0;
    const server = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body);
      if (req.url !== '/v1/responses' || req.method !== 'POST' || request.model !== 'test-model' ||
          request.stream !== true || req.headers.authorization !== 'Bearer synthetic-api-key' ||
          req.headers['x-openai-actor-authorization'] !== 'synthetic-actor') {
        res.writeHead(403).end();
        return;
      }
      received++;
      if (status === 401) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'auth-echo synthetic-actor synthetic-api-key' } }));
        return;
      }
      const item = { type: 'message', id: 'msg', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: 'ok', annotations: [] }] };
      const response = { id: 'res', object: 'response', created_at: 1, model: 'test-model', status: 'completed',
        output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of [
        { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
        { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
        { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: 'ok' },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response },
      ]) res.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
      res.end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.close(); });
    const addr = server.address();
    assert(addr && typeof addr !== 'string');
    writeFileSync(join(f.root, 'models.json'), JSON.stringify({ providers: { 'private-test': {
      api: 'openai-responses', baseUrl: 'http://127.0.0.1:' + addr.port + '/v1',
      apiKey: 'synthetic-api-key', authHeader: true, headers: { 'X-OpenAI-Actor-Authorization': 'synthetic-actor' },
      models: [{ id: 'test-model', name: 'Test', reasoning: true }],
    } } }));
    const settings = validateSettings(piSettings(f.root, process.env.ANYSWARM_TEST_PI_MODULE!), false, true);
    const result = await turn(f, { ...f.base, settings: { ...settings, backend: 'pi' } }, { shared: true });
    const secret = /synthetic-api-key|synthetic-actor|auth-echo|401 Unauthorized/;
    assert(!secret.test(JSON.stringify({ settings, result })));
    assert.equal(result.code, status === 200 ? 0 : 1);
    let persisted = false;
    for (const file of readdirSync(f.home, { recursive: true, encoding: 'utf8' })) {
      if (!/\.jsonl?$/.test(file)) continue;
      const body = readFileSync(join(f.home, file), 'utf8');
      assert(!secret.test(body), 'credential or HTTP failure detail persisted');
      if (file.endsWith('.jsonl') && body.includes('"role":"assistant"')) {
        persisted = true;
        assert(body.includes(status === 200 ? '"text":"ok"' : '"errorMessage":"UNAVAILABLE"'));
      }
    }
    assert(persisted);
    assert.equal(received, 1);
    if (status === 200) assert.deepEqual(result.frames.at(-1), { type: 'final', text: 'ok' });
    else assert.deepEqual(result.frames.at(-1), { type: 'event', name: 'native.failure', data: { code: 'UNAVAILABLE' } });
  });

test('native Worker exposes a granted tool, returns its result and resumes only its owner', async t => {
  const f = fixture(t);
  const first = await turn(f, f.base);
  assert.equal(first.code, 0, first.stderr);
  assert.deepEqual(first.frames.filter(x => x.type === 'session'), [
    { type: 'session', backend: 'codex', sessionId: 'thread-one', resumed: false },
  ]);
  assert.equal(first.frames.filter(x => x.type === 'call').length, 1);
  assert.deepEqual(first.frames.at(-1), { type: 'final', text: '{"method":"stop"}' });
  const second = await turn(f, { ...f.base, activation: { ...f.base.activation, id: 'second' } }, { denied: true });
  assert.equal(second.code, 0, second.stderr);
  assert.equal(second.frames.find(x => x.type === 'session')?.resumed, true);
  const requests = readFileSync(f.log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.ok(requests.some(x => x.method === 'thread/resume' && x.params.threadId === 'thread-one'));
  assert.ok(requests.some(x => x.toolResult?.success === false && x.toolResult.contentItems[0].text.includes('DENIED')));
  assert.doesNotMatch(JSON.stringify([...first.frames, ...second.frames]), /temporary-secret/);
});

test('a resumed native tool definition grants no authority after removal', async t => {
  const f = fixture(t);
  assert.equal((await turn(f, f.base)).code, 0);
  const next = await turn(f, { ...f.base, tools: [], activation: { ...f.base.activation, id: 'second' } });
  assert.equal(next.code, 0);
  assert.equal(next.frames.filter(x => x.type === 'call').length, 0);
  const requests = readFileSync(f.log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.ok(requests.some(x => x.toolResult?.success === false && x.toolResult.contentItems[0].text.includes('DENIED')));
});

test('a different owner, native thread or model cannot reuse a persisted session', async t => {
  for (const change of ['owner', 'model', 'thread']) {
    const f = fixture(t, change === 'thread' ? 'wrong-owner' : 'normal');
    assert.equal((await turn(f, f.base)).code, 0);
    let second: NativeInput = { ...f.base, activation: { ...f.base.activation, id: 'second' } };
    if (change === 'model') second = { ...second, settings: { ...second.settings, model: 'different' } };
    else if (change === 'owner') {
      const directory = join(f.home, '.anyswarm-native', readdirSync(join(f.home, '.anyswarm-native'))[0]!);
      const file = join(directory, 'state.json');
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      writeFileSync(file, JSON.stringify({ ...saved, owner: 'another-owner' }));
    }
    const result = await turn(f, second);
    assert.equal(result.code, 1);
    assert.equal(result.frames.filter(x => x.type === 'call').length, 0);
    assert.equal(result.frames.at(-1)?.type, 'event');
  }
});

test('invalid endpoint configuration is rejected before a native process receives input', async t => {
  const f = fixture(t);
  const result = await turn(f, { ...f.base, settings: { ...f.base.settings, baseUrl: 'https://user:secret@example.com/v1' } });
  assert.equal(result.code, 1);
  assert.equal(readFileSync(f.log, 'utf8'), '');
  assert.doesNotMatch(JSON.stringify(result.frames), /secret|example/);
});

test('an unavailable native client fails explicitly without selecting another backend', async t => {
  const f = fixture(t);
  const result = await turn(f, { ...f.base, settings: { ...f.base.settings, binary: join(f.root, 'absent') } });
  assert.equal(result.code, 1);
  assert.equal(result.frames.filter(x => x.type === 'session').length, 0);
  assert.equal(result.frames.filter(x => x.type === 'final').length, 0);
});

test('a request for another native thread cannot reach the activation port', async t => {
  const f = fixture(t, 'wrong-thread');
  const result = await turn(f, f.base);
  assert.equal(result.code, 0);
  assert.equal(result.frames.filter(x => x.type === 'call').length, 0);
  assert.equal(result.frames.filter(x => x.type === 'final').length, 1);
});

test('an interrupted native turn never produces a final success frame', async t => {
  const f = fixture(t, 'interrupted');
  const result = await turn(f, f.base);
  assert.equal(result.code, 1);
  assert.equal(result.frames.filter(x => x.type === 'final').length, 0);
});

test('FreeHand tools-only is rejected before launching its bash-based native client', async t => {
  const f = fixture(t);
  const result = await turn(f, { ...f.base, settings: { ...f.base.settings, backend: 'freehand' } });
  assert.equal(result.code, 1);
  assert.deepEqual(result.frames, [{ type: 'event', name: 'native.failure', data: { code: 'UNSUPPORTED' } }]);
  assert.equal(readFileSync(f.log, 'utf8'), '');
});

test('a malformed Host result prevents a native final message from reporting success', async t => {
  const f = fixture(t);
  const result = await turn(f, f.base, { corruptReply: true });
  assert.equal(result.code, 1);
  assert.equal(result.frames.filter(x => x.type === 'final').length, 0);
});

test('only an explicitly trusted recorder gets native command text and exit status, never the raw output', async t => {
  const f = fixture(t, 'command');
  const normal = await turn(f, f.base);
  assert.equal(normal.code, 0);
  assert.doesNotMatch(JSON.stringify(normal.frames), /job.py|not-collected/);
  const replay = await turn(f, { ...f.base, activation: { ...f.base.activation, id: 'follow-up' },
    settings: { ...f.base.settings, captureCommands: true } });
  const row = replay.frames.find(r => r.type === 'event' && r.name === 'native.effect');
  assert.ok(row && row.type === 'event');
  assert.match(JSON.stringify(row.data), /python3 job.py claim parser/);
  assert.match(JSON.stringify(row.data), /"exitCode":1/);
  assert.doesNotMatch(JSON.stringify(row.data), /not-collected/);
});

test('a native command approval request is declined without reaching the activation port', async t => {
  const f = fixture(t, 'approval');
  const result = await turn(f, f.base);
  assert.equal(result.code, 0);
  assert.equal(result.frames.filter(frame => frame.type === 'call').length, 0);
  const native = readFileSync(f.log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.ok(native.some(frame => frame.toolResult?.decision === 'decline'));
  assert.equal(result.frames.filter(frame => frame.type === 'final').length, 1);
});

test('a Pi abort or output failure cannot reuse a previous assistant answer as a completed turn', async t => {
  for (const status of ['aborted', 'error', 'length', 'toolUse', 'no-message', 'recovered']) {
    const f = fixture(t);
    const module = join(f.root, 'pi.mjs');
    writeFileSync(module, `
      let listener;
      export const ModelRuntime={create:async()=>({registerProvider(){},getModel(){return {
        id:'test-model',provider:'anyswarm',baseUrl:${JSON.stringify(f.base.settings.baseUrl)}
      }}})};
      export const SessionManager={create(){return {appendMessage(){}}},open(){return {appendMessage(){}}}};
      export const SettingsManager={inMemory(){return {}}};
      export function createExtensionRuntime(){return {}}
      export async function createAgentSession(options){return {session:{
        sessionId:'pi-thread',sessionFile:options.agentDir+'/sessions/one.jsonl',
        model:options.model,thinkingLevel:'medium',
        subscribe(fn){listener=fn;return ()=>{}},
        async prompt(){if(${JSON.stringify(status)}==='recovered'){listener({type:'message_end',message:{role:'assistant',stopReason:'error'}});listener({type:'message_end',message:{role:'assistant',stopReason:'stop'}})}else if(${JSON.stringify(status)}!=='no-message')listener({type:'message_end',message:{role:'assistant',stopReason:${JSON.stringify(status)}}})},
        getLastAssistantText(){return ${JSON.stringify(status)}==='recovered'?'recovered assistant output':'previous assistant output'},dispose(){},
      }}};
    `);
    const result = await turn(f, { ...f.base, settings: { ...f.base.settings, backend: 'pi', module } });
    assert.equal(result.code, status === 'recovered' ? 0 : 1, status);
    assert.equal(result.frames.filter(frame => frame.type === 'final').length, status === 'recovered' ? 1 : 0, status);
  }
});

for (const backend of ['freehand','dsh'] as const) {
  test(backend + ' keeps the shared cwd local across ACP launches and projects outgoing Responses', async t => {
    const f = fixture(t);
    const bodies: string[] = [];
    const endpoint = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      if (req.url !== '/v1/responses' || req.headers.authorization !== 'Bearer temporary-secret') {
        res.writeHead(403).end();
        return;
      }
      bodies.push(body);
      res.end('ok');
    });
    endpoint.listen(0, '127.0.0.1');
    t.after(() => endpoint.close());
    await once(endpoint, 'listening');
    const address = endpoint.address();
    assert.ok(address && typeof address !== 'string');
    const input = { ...f.base, settings: { ...f.base.settings, backend, workspace: 'writable' as const,
      baseUrl: 'http://127.0.0.1:' + address.port + '/v1' } };
    writeFileSync(f.binary, '#!' + process.execPath + '\n' + `
      const fs = require('node:fs');
      const name = process.env.DSH_HOME ? 'deepseek-harness-acp' : 'freehand';
      const url = process.env.DSH_HOME
        ? JSON.parse(fs.readFileSync(process.env.DSH_HOME + '/profiles/acp/cordis.patch.yml'))
            .find(p => p.id === 'llm-pi-ai').config.providers.anyswarm.baseURL
        : process.argv[process.argv.indexOf('--api-base') + 1];
      const key = process.env.ANYSWARM_SESSION_API_KEY;
      if (key === 'temporary-secret') process.exit(1);
      if (process.env.FREEHAND_HOME) {
        const instructions = fs.readFileSync(process.env.FREEHAND_HOME + '/AGENTS.md', 'utf8');
        if (instructions.includes(process.argv[1]) || process.env.ANYSWARM_FREEHAND !== process.argv[1]) process.exit(1);
      }
      const send = packet => console.log(JSON.stringify(packet));
      require('node:readline').createInterface({input:process.stdin}).on('line', async line => {
        const {method,id,params} = JSON.parse(line);
        if (method === 'initialize') send({id,result:{protocolVersion:1,agentInfo:{name}}});
        if (['session/new','session/load','session/resume'].includes(method)) {
          if (params.cwd !== process.cwd()) process.exit(1);
          fs.appendFileSync('visits', method + ' ');
          send({id,result:{sessionId:'shared'}});
        }
        if (method === 'session/set_config_option')
          send({id,result:{configOptions:[{id:'reasoning_effort',currentValue:'medium'}]}});
        if (method === 'session/prompt') {
          const response = await fetch(url + '/responses', {
            method:'POST', headers:{authorization:'Bearer ' + key},
            body:JSON.stringify({model:'test-model',input:[process.cwd(),process.env.HOME,key]}),
          });
          if (await response.text() !== 'ok') process.exit(1);
          send({method:'session/update',params:{sessionId:'shared',update:{
            sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done'}}}});
          send({id,result:{stopReason:'end_turn'}});
        }
      });
    `);
    for (const id of ['first', 'second']) {
      const result = await turn(f, { ...input, activation: { ...input.activation, id } }, { shared: true });
      assert.equal(result.code, 0, result.stderr);
    }
    assert.equal(readFileSync(join(f.project, 'visits'), 'utf8'),
      backend === 'dsh' ? 'session/new session/resume ' : 'session/new session/load ');
    assert.equal(bodies.length, 2);
    for (const body of bodies) assert.deepEqual(JSON.parse(body).input, ['.', '~', '[credential]']);
  });

  test(backend + ' returns only assistant chunks after the last tool, never pre-tool progress', async t => {
    const f = fixture(t);
    const native = backend === 'freehand' ? 'freehand' : 'deepseek-harness-acp';
    writeFileSync(f.binary, '#!' + process.execPath + '\n' + `
      const send = packet => process.stdout.write(JSON.stringify(packet) + '\\n');
      const update = value => send({method:'session/update',params:{sessionId:'session',update:value}});
      const chunk = text => update({sessionUpdate:'agent_message_chunk',content:{type:'text',text}});
      require('node:readline').createInterface({input:process.stdin}).on('line', line => {
        const {method,id,params}=JSON.parse(line);
        if (method==='initialize') send({id,result:{protocolVersion:1,agentInfo:{name:${JSON.stringify(native)}}}});
        if (['session/new','session/load','session/resume'].includes(method)) send({id,result:{sessionId:'session'}});
        if (method==='session/set_config_option')
          send({id,result:{configOptions:[{id:'reasoning_effort',currentValue:'medium'}]}});
        if (method==='session/prompt') {
          chunk('Checking the worktree.\\n');
          update({sessionUpdate:'tool_call',toolCallId:'shell-1',status:'in_progress'});
          update({sessionUpdate:'tool_call_update',toolCallId:'shell-1',status:'completed'});
          if (params.prompt[0].text!=='silent') { chunk('first-'); chunk('second'); }
          send({id,result:{stopReason:'end_turn'}});
        }
      });
    `,{mode:0o700});
    const input = { ...f.base, settings:{...f.base.settings,backend,workspace:'writable' as const} };
    const result = await turn(f,input);
    assert.equal(result.code,0,result.stderr);
    assert.deepEqual(result.frames.at(-1),{type:'final',text:'first-second'});
    const silent = await turn(f,{...input,prompt:'silent',activation:{...input.activation,id:'second'}});
    assert.notEqual(silent.code,0);
    assert.equal(silent.frames.some(frame=>frame.type==='final'),false);
  });
}

test('native RPC children keep distinct approved temporary directories across launches', async t => {
  const {RpcProcess}=await import('../../../src/native-sessions/common.js');
  const previous=process.env.TMPDIR;
  const homes=[fixture(t).home,fixture(t).home];
  try {
    for (const temp of [...homes,...homes]) {
      process.env.TMPDIR=temp;
      const rpc=new RpcProcess(process.execPath,['-e',`
        require('node:readline').createInterface({input:process.stdin}).once('line', line=>{
          console.log(JSON.stringify({id:JSON.parse(line).id,result:require('node:os').tmpdir()}));
        });
      `],{HOME:join(temp,'private')});
      try{assert.equal(await rpc.request('temp',{}),temp);}
      finally{await rpc.close();}
    }
  }finally{
    if(previous===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=previous;
  }
});
