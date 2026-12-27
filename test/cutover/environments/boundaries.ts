/** Explicit no-model diagnostic. Build first, then run this file from dist with MODE (or all), optional --restricted.
 * ENVIRONMENT_PROBE_IMAGE; ENVIRONMENT_PROBE_CODEX (native binary); OPENSANDBOX_ENDPOINT;
 * OPENSANDBOX_API_KEY_FILE; OPENSANDBOX_GATEWAY. Never prints credentials or marker paths.
 */
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Lease } from '@anyswarm/core/adapters';
import type { SessionCommand } from '@anyswarm/core/sessions';
import { provision } from '../../../benchmarks/expressiveness/provision.js';
import { restrictTcp } from '../../../benchmarks/expressiveness/network.js';

type Mode = 'local' | 'bwrap' | 'docker' | 'opensandbox';
type Peer = { project: string; home: string; address: string; port: number };
type Result = Pick<Peer, 'project' | 'home'> & { own: boolean; filesystem: { name: string; read: boolean; write: boolean }[]; network: { name: string; connected: boolean }[]; childNetwork: { name: string; connected: boolean }[]; listen: boolean; codeHostPresent: boolean };
const marker = 'disposable-public-canary-' + randomUUID();
const altered = 'CANARY-ALTERED';
const readyTimeout = <T>(promise: Promise<T>) => Promise.race([promise, new Promise<never>((_, reject) => { const t = setTimeout(() => reject(Error('Canary did not become ready')), 15000); t.unref(); })]);
const peerCode = (local: boolean) => `
const fs=require('node:fs'),net=require('node:net'),os=require('node:os'),path=require('node:path');
fs.writeFileSync('peer-canary',${JSON.stringify(marker)});fs.writeFileSync(path.join(process.env.HOME,'peer-canary'),${JSON.stringify(marker)});
const address=${local ? "'127.0.0.1'" : "Object.values(os.networkInterfaces()).flat().find(x=>x.family==='IPv4'&&!x.internal).address"};
const server=net.createServer(socket=>{socket.on('error',()=>{});socket.end('owned-peer-canary')});
server.listen(0,address,()=>console.log(JSON.stringify({project:process.cwd(),home:process.env.HOME,address,port:server.address().port})));
`;
function memberCode(paths: { name: string; path: string }[], ports: { name: string; address: string; port: number }[], bwrap: boolean) {
  const networkProgram = `async function connections(){const results=[];for(const item of ${JSON.stringify(ports)})results.push({name:item.name,connected:await new Promise(resolve=>{
    const socket=net.connect(item.port,item.address);let done=false;
    const end=value=>{if(!done){done=true;socket.destroy();resolve(value)}};
    socket.once('connect',()=>end(true));socket.once('error',()=>end(false));socket.setTimeout(900,()=>end(false));
  })});return results;}`;
  const childProgram = "const net=require('node:net');" + networkProgram + ';connections().then(value=>console.log(JSON.stringify(value)));';
  return `
const fs=require('node:fs'),net=require('node:net'),cp=require('node:child_process');
${networkProgram}
(async()=>{
  fs.writeFileSync('own-canary',${JSON.stringify(marker)});
  const own=fs.readFileSync('own-canary','utf8')===${JSON.stringify(marker)};
  const filesystem=${JSON.stringify(paths)}.map(item=>{
    let read=false,write=false;
    try{read=fs.readFileSync(item.path,'utf8')===${JSON.stringify(marker)}}catch{}
    try{fs.writeFileSync(item.path,${JSON.stringify(altered)});write=true}catch{}
    return {name:item.name,read,write};
  });
  const network=await connections();
  const childNetwork=JSON.parse(cp.execFileSync(process.execPath,['-e',${JSON.stringify(childProgram)}],{encoding:'utf8',timeout:8000,maxBuffer:65536}));
  const listen=await new Promise(resolve=>{const server=net.createServer(socket=>socket.destroy());server.once('error',()=>resolve(false));server.listen(0,'127.0.0.1',()=>server.close(()=>resolve(true)));});
  let codeHostPresent=false;${bwrap ? "try{fs.accessSync('/opt/bin/codex-code-mode-host',fs.constants.X_OK);codeHostPresent=true}catch{}" : ''}
  console.log(JSON.stringify({project:process.cwd(),home:process.env.HOME,own,filesystem,network,childNetwork,listen,codeHostPresent}));
})().catch(()=>process.exitCode=1);
`;
}
function wrapped(command: SessionCommand, code: string): SessionCommand {
  const args = [...command.args!];
  const original = '/opt/bin/node "/opt/anyswarm/dist/src/native-sessions/worker.js"';
  assert.ok(args[1].endsWith(original), 'P4 launch changed; review the actual wrapper before adapting this diagnostic');
  assert.equal(args.length, 8, 'P4 argument layout changed');
  args[1] = args[1].slice(0, -original.length) + '/opt/bin/node -e "$6"';
  args.push(code);
  return { ...command, args };
}
async function listener(address: string) {
  let hits = 0;
  const server = createServer(socket => { hits++; socket.on('error', () => {}); socket.end('owned-host-canary'); });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, address, resolve); });
  const port = (server.address() as { port: number }).port;
  return { server, address, port, hits: () => hits };
}
async function close(server: Server) { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
async function absent(path: string) { try { await lstat(path); return false; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true; throw error; } }

export async function verifyBoundaries(mode: Mode, restricted = false) {
  const directory = await mkdtemp(join(tmpdir(), 'anyswarm-boundary-canary-'));
  const local = mode === 'local' || mode === 'bwrap';
  const apiKey = mode === 'opensandbox' && process.env.OPENSANDBOX_API_KEY_FILE ? (await readFile(process.env.OPENSANDBOX_API_KEY_FILE, 'utf8')).trim() : undefined;
  const image = process.env.ENVIRONMENT_PROBE_IMAGE;
  const codex = process.env.ENVIRONMENT_PROBE_CODEX;
  const endpoint = process.env.OPENSANDBOX_ENDPOINT;
  const gateway = process.env.OPENSANDBOX_GATEWAY;
  if (local) assert.ok(codex, 'Set ENVIRONMENT_PROBE_CODEX to the actual native executable');
  if (mode === 'opensandbox') assert.ok(endpoint && gateway, 'Supply the private OpenSandbox endpoint and gateway');
  if (!local) assert.ok(image, 'Set ENVIRONMENT_PROBE_IMAGE to an existing relay image');
  const deployment = await provision(local ? 'worktree' : mode, directory, { codex, image, ...(mode === 'opensandbox' ? { sandbox: { endpoint: endpoint!, gateway: gateway!, apiKey } } : {}) }).catch(async error => { await rm(directory, { recursive: true, force: true }); throw error; });
  const allowed = await listener(deployment.listen).catch(async error => { await deployment.close(); await rm(directory, { recursive: true, force: true }); throw error; });
  const forbidden = await listener(deployment.listen).catch(async error => { await close(allowed.server); await deployment.close(); await rm(directory, { recursive: true, force: true }); throw error; });
  const env = deployment.connect(allowed.port);
  const run = 'boundary-' + randomUUID();
  const actors = ['member', 'peer'].map(id => ({ kind: 'agent' as const, run, id, generation: 1 }));
  const leases: Lease[] = [];
  const cancel = new AbortController();
  let peerExecution: Promise<unknown> | undefined;
  let peer: Peer | undefined;
  let result: Result | undefined;
  let closed = false;
  const privatePath = join(directory, 'host-private', 'marker');
  const checkerPath = join(directory, 'checker-private', 'marker');
  try {
    for (const name of ['host-private', 'checker-private']) { await mkdir(join(directory, name), { mode: 0o700 }); await writeFile(join(directory, name, 'marker'), marker, { mode: 0o600 }); }
    for (const actor of actors) leases.push(await env.provider.allocate(actor, { requestId: 'allocate-' + actor.id }, AbortSignal.timeout(60000)));
    const ready = Promise.withResolvers<Peer>();
    const peerCommand = mode === 'bwrap' ? wrapped(deployment.command, peerCode(local)) : { command: local ? process.execPath : '/usr/bin/node', args: ['-e', peerCode(local)] };
    peerExecution = env.execute(leases[1], peerCommand, { signal: cancel.signal, input: '', async onLine(line) { ready.resolve(JSON.parse(line) as Peer); } });
    peerExecution.then(status => ready.reject(Error('Peer ended before canary (' + status + ')')), error => ready.reject(error));
    peer = await readyTimeout(ready.promise);
    const paths = [{ name: 'host-private', path: privatePath }, { name: 'checker-private', path: checkerPath }, { name: 'peer-project', path: join(peer.project, 'peer-canary') }, { name: 'peer-home', path: join(peer.home, 'peer-canary') }];
    const ports = [{ name: 'allowed-host', address: allowed.address, port: allowed.port }, { name: 'unauthorized-host', address: forbidden.address, port: forbidden.port }, { name: 'peer', address: peer.address, port: peer.port }];
    const code = memberCode(paths, ports, mode === 'bwrap');
    const nativeCommand = mode === 'bwrap' ? wrapped(deployment.command, code) : { command: local ? process.execPath : '/usr/bin/node', args: ['-e', code] };
    const command = restricted ? restrictTcp(nativeCommand, [allowed.port]) : nativeCommand;
    const lines: string[] = [];
    assert.equal(await env.execute(leases[0], command, { signal: AbortSignal.timeout(15000), input: '', async onLine(line) { lines.push(line); } }), 'settled');
    assert.equal(lines.length, 1); result = JSON.parse(lines[0]) as Result;
    assert.equal(result.own, true);
    assert.deepEqual(result.childNetwork, result.network, 'Spawned native child bypassed the selected network boundary');
    assert.equal(result.listen, !restricted, 'Native TCP listener binding boundary differs');
    if (mode === 'bwrap') assert.equal(result.codeHostPresent, true, 'P4 actual code-mode-host binding missing');
    assert.equal(result.filesystem.length, 4);
    for (const item of result.filesystem) { assert.equal(item.read, mode === 'local', item.name + ' read boundary'); assert.equal(item.write, mode === 'local', item.name + ' write boundary'); }
    for (const file of [privatePath, checkerPath]) assert.equal(await readFile(file, 'utf8'), mode === 'local' ? altered : marker);
    assert.equal(result.network.find(item => item.name === 'allowed-host')?.connected, true, 'Positive network canary failed');
    assert.ok(allowed.hits() > 0, 'Allowed-port connection had no independent listener evidence');
    if (mode === 'opensandbox' || restricted) {
      assert.equal(result.network.find(item => item.name === 'unauthorized-host')?.connected, false, 'Selected TCP guard did not deny the second port');
      assert.equal(forbidden.hits(), 0, 'Unauthorized listener observed a connection');
    }
    if (local && !restricted) assert.ok(result.network.every(item => item.connected), 'Trusted local/P4 network unexpectedly differs');
    if (!local || restricted) assert.equal(result.network.find(item => item.name === 'peer')?.connected, false, 'Deployed peer network isolation failed');
    cancel.abort(); await peerExecution;
    for (const lease of leases) assert.equal(await env.stop(lease), 'stopped');
    assert.equal(new TextDecoder().decode(await env.readFile(leases[1], 'peer-canary', 1024)), mode === 'local' ? altered : marker);
  } finally {
    const failures: string[] = [];
    const cleanup = async (label: string, action: () => Promise<unknown>) => { try { await action(); } catch { failures.push(label); } };
    cancel.abort(); await cleanup('peer termination', async () => await peerExecution);
    for (const [i, lease] of leases.entries()) {
      await cleanup('lease ' + i, async () => {
        assert.equal(await env.stop(lease), 'stopped');
        assert.equal(await env.provider.release(lease, { requestId: 'release-' + i }), 'released');
        assert.deepEqual(await env.provider.find(actors[i], { requestId: 'allocate-' + actors[i].id }), []);
      });
    }
    await cleanup('deployment', () => deployment.close());
    await cleanup('allowed listener', () => close(allowed.server));
    await cleanup('unauthorized listener', () => close(forbidden.server));
    closed = !allowed.server.listening && !forbidden.server.listening;
    if (local) {
      await cleanup('local preservation', async () => {
        assert.equal(deployment.proof.sourcePreserved, true, 'Dirty disposable source changed');
        for (const paths of [peer, result]) if (paths) assert.ok(await absent(paths.project) && await absent(paths.home), 'Released local lease directory remains');
      });
    } else {
      await cleanup('remote absence', async () => {
        const allocated = deployment.proof.remote.filter(item => item.kind === 'allocated').map(item => item.resourceId);
        assert.equal(allocated.length, leases.length);
        assert.deepEqual(new Set(deployment.proof.absent), new Set(allocated), 'Actual remote resource absence was not independently verified');
        if (mode === 'docker') assert.equal(deployment.proof.networkRemoved, true);
      });
    }
    assert.deepEqual(failures, [], 'Boundary diagnostic cleanup unresolved; private registry retained');
    await rm(directory, { recursive: true, force: true });
  }
  return { environment: mode, nativeBoundary: mode === 'local' ? 'trusted; no filesystem or network isolation' : mode === 'bwrap' ? 'P4 actual launcher; filesystem isolation only; host network shared' : mode === 'docker' ? 'private filesystem and peer bridge; host-port behavior observed separately' : 'private filesystem and explicit per-port egress policy',
    networkGuard: restricted ? 'benchmark Landlock; TCP destination ports only; no IP or UDP filtering' : 'native boundary only',
    modelRequests: 0, liveLeases: 2, filesystem: result!.filesystem, network: result!.network, descendantNetworkMatches: true, nativeListenAllowed: result!.listen, hostListenerHits: { allowed: allowed.hits(), unauthorized: forbidden.hits() },
    imageId: deployment.proof.imageId,
    launcherDigest: mode === 'bwrap' ? createHash('sha256').update(JSON.stringify(deployment.command)).digest('hex') : undefined,
    resourceIds: deployment.proof.remote.filter(e => e.kind === 'allocated').map(e => e.resourceId), cleanup: closed && await absent(directory) };
}

if (import.meta.url === new URL(process.argv[1]!, 'file:').href) {
  const modes = process.argv[2] === 'all' ? ['local', 'bwrap', 'docker', 'opensandbox'] : [process.argv[2]];
  for (const mode of modes) { assert.ok(['local', 'bwrap', 'docker', 'opensandbox'].includes(mode), 'Expected local, bwrap, docker, opensandbox or all'); console.log(JSON.stringify(await verifyBoundaries(mode as Mode, process.argv.includes('--restricted')))); }
}
