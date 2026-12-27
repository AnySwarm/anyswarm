// Explicit no-model probe. Requires the selected environment and a packaged relay image.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dockerEnvironment, openSandboxEnvironment } from '../../../src/environments/index.js';
import type { ExecutionEnvironment } from '../../../src/contracts/session.js';

export async function verifyEnvironment(environment: ExecutionEnvironment, node = '/usr/bin/node') {
  const agent = { kind: 'agent', run: 'environment-probe', id: 'first', generation: 1 } as const;
  const request = { requestId: 'member' };
  const lease = await environment.provider.allocate(agent, request, AbortSignal.timeout(60000));
  let passed = false;
  try {
    const output: string[] = [];
    const command = { command: node, args: ['-e', `
      const fs=require('node:fs'),r=require('node:readline').createInterface({input:process.stdin});
      r.on('close',()=>process.stdin.destroy());
      r.on('line',line=>{if(line==='first'){console.log('question');}
        else {fs.writeFileSync('out',line);fs.writeFileSync(process.env.HOME+'/memory','saved');console.log('done');r.close();}});
    `] };
    assert.equal(await environment.execute(lease, command, {
      signal: AbortSignal.timeout(10000), input: 'first',
      async onLine(line) { output.push(line); return line === 'question' ? 'answer' : undefined; },
    }), 'settled');
    assert.deepEqual(output, ['question', 'done']);
    output.length = 0;
    assert.equal(await environment.execute(lease, { command: node, args: ['-e', `
      const fs=require('node:fs'),{execFileSync}=require('node:child_process');
      console.log(process.getuid());console.log(fs.readFileSync('out','utf8'));console.log(fs.readFileSync(process.env.HOME+'/memory','utf8'));
      try{fs.readFileSync('/proc/1/environ');console.log('UNSAFE')}catch{console.log('DENIED')}
      fs.copyFileSync('/bin/true','executable');fs.chmodSync('executable',0o700);execFileSync('./executable');
      fs.writeFileSync('/tmp/environment-probe','temporary');console.log(fs.readFileSync('/tmp/environment-probe','utf8'));
      fs.symlinkSync('out','unsafe');
    `] }, { signal: AbortSignal.timeout(10000), input: 'again', async onLine(line) { output.push(line); } }), 'settled');
    assert.deepEqual(output, ['1000', 'answer', 'saved', 'DENIED', 'temporary']);
    const cancel = new AbortController();
    const started = Promise.withResolvers<void>();
    let child = 0;
    const long = environment.execute(lease, { command: node, args: ['-e', `
      const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});
      console.log(c.pid);setInterval(()=>{},1000);
    `] }, { signal: cancel.signal, input: '', async onLine(line) { child = Number(line); started.resolve(); } });
    await started.promise;
    cancel.abort();
    assert.equal(await long, 'failed');
    assert.equal(await environment.stop(lease), 'stopped');
    output.length = 0;
    assert.equal(await environment.execute(lease, { command: node, args: ['-e', `
      try{process.kill(${child},0);console.log('UNSAFE')}catch(e){console.log(e.code)}
    `] }, { signal: AbortSignal.timeout(10000), input: '', async onLine(line) { output.push(line); } }), 'settled');
    assert.deepEqual(output, ['ESRCH']);
    assert.equal(await environment.stop(lease), 'stopped');
    assert.equal(new TextDecoder().decode(await environment.readFile(lease, 'out', 100)), 'answer');
    await assert.rejects(environment.readFile(lease, 'out', 3));
    await assert.rejects(environment.readFile(lease, 'unsafe', 100));
    await assert.rejects(environment.readFile(lease, '../home/memory', 100));
    passed = true;
  } finally {
    assert.equal(await environment.provider.release(lease, { requestId: 'release' }), 'released');
    assert.deepEqual(await environment.provider.find(agent, request), []);
  }
  return { passed, modelRequests: 0, activations: 4, resumedFiles: true, nativeUid: 1000, privateControlDenied: true, executableWorkspace: true, temporaryDirectory: true, detachedChildStopped: true, exportChecked: true, resources: 'released' };
}

if (import.meta.url === new URL(process.argv[1]!, 'file:').href) {
  const mode = process.argv[2];
  const image = process.env.ENVIRONMENT_PROBE_IMAGE;
  assert.ok(image, 'Set ENVIRONMENT_PROBE_IMAGE to a local image containing the relay');
  const root = mkdtempSync(join(tmpdir(), 'anyswarm-environment-probe-'));
  const environment = mode === 'docker' ? dockerEnvironment({ root, image }) : mode === 'opensandbox' ? openSandboxEnvironment({
    root, image, endpoint: process.env.OPENSANDBOX_ENDPOINT!,
    apiKey: process.env.OPENSANDBOX_API_KEY_FILE ? readFileSync(process.env.OPENSANDBOX_API_KEY_FILE, 'utf8').trim() : process.env.OPENSANDBOX_API_KEY,
    timeoutSeconds: 600,
  }) : undefined;
  assert.ok(environment, 'Expected docker or opensandbox');
  try { console.log(JSON.stringify({ environment: mode, ...await verifyEnvironment(environment) })); }
  finally { rmSync(root, { recursive: true, force: true }); }
}
