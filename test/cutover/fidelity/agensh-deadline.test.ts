import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureAgenshDeadline } from '../../../benchmarks/fidelity/candidate/agensh/live.js';

test('archive download latency does not move the recorded SHA response boundary', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agensh-deadline-'));
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  let archiveRequest: () => void = () => {};
  const started = new Promise<void>((resolve) => (archiveRequest = resolve));
  let now = 1000;
  const server = createServer(async (req, res) => {
    if (req.url?.endsWith('/branches/main')) {
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ commit: { id: 'a'.repeat(40) } }));
      return;
    }
    archiveRequest();
    await gate;
    res.writeHead(200).end('archive bytes');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address() as { port: number };
  try {
    const pending = captureAgenshDeadline({
      directory,
      cutoff: 900,
      now: () => now,
      services: { gitea: 'http://127.0.0.1:' + address.port, organization: 'team', gitAuthorization: '' },
    });
    await started;
    now = 9000;
    release();
    const result = await pending;
    assert.equal(result.cutoff, 900);
    assert.equal(result.captureStartedAt, 1000);
    assert.equal(result.shaRespondedAt, 1000);
    assert.equal(result.archiveReadyAt, 9000);
    assert.equal(result.capturedAt, result.archiveReadyAt);
    assert.equal(result.head, 'a'.repeat(40));
  } finally {
    release();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

test('the pinned-reference export adapter records SHA receipt before an archive-only delay', async () => {
  const { execFileSync } = await import('node:child_process');
  const { resolve } = await import('node:path');
  // Execute the actual adapter method without starting services. Only its HTTP,
  // clock and archive-export boundaries are replaced; the method remains intact.
  const script = String.raw`
import ast,json,sys,tempfile
from pathlib import Path
source=ast.parse(Path(sys.argv[1]).read_text())
method=next(n for c in source.body if isinstance(c,ast.ClassDef) and c.name=='Deployment' for n in c.body if isinstance(n,ast.FunctionDef) and n.name=='export')
module=ast.Module(body=[method],type_ignores=[])
clock=[1.0]
class Time:
 @staticmethod
 def time():return clock[0]
def write_json(path,value):path.write_text(json.dumps(value))
with tempfile.TemporaryDirectory() as temporary:
 work=Path(temporary)
 def call(*args,**kwargs):
  archive=work/'export'/'fixture'/'submission.tar.gz';archive.parent.mkdir(parents=True);archive.write_bytes(b'archive');clock[0]=9.0
 scope={'time':Time,'write_json':write_json,'TASK':'fixture','IMAGES':{'export':'isolated'},'call':call,'digest':lambda path:'digest'}
 exec(compile(module,'reference-export','exec'),scope)
 class Fixture:
  start_ms=0;seconds=1;project='private';root=work;data=work
  @staticmethod
  def request(*args):return {'commit':{'id':'a'*40}}
 fixture=Fixture();fixture.work=work
 print(json.dumps(scope['export'](fixture)))
`;
  const result = JSON.parse(
    execFileSync(
      'python3',
      ['-I', '-B', '-c', script, resolve('benchmarks/fidelity/reference/agensh/live/launch.py')],
      { encoding: 'utf8' },
    ),
  );
  assert.equal(result.captureStartedAt, 1000);
  assert.equal(result.shaRespondedAt, 1000);
  assert.equal(result.atMs, result.shaRespondedAt);
  assert.equal(result.archiveReadyAt, 9000);
});
