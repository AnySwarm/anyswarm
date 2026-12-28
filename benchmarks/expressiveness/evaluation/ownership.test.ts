import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
const directory = fileURLToPath(new URL('.', import.meta.url));
const simulate = (mode: string) => JSON.parse(execFileSync('python3', ['-I', '-c', `
import sys;sys.path.insert(0,${JSON.stringify(directory)})
import json,pathlib,subprocess,tempfile,types
import isolate
mode=${JSON.stringify(mode)}
with tempfile.TemporaryDirectory() as tmp:
 root=pathlib.Path(tmp);archive=root/'source.tar.gz';archive.write_bytes(b'controlled archive')
 candidate=isolate.BuiltCandidate('pastel',archive,root,'owned-label')
 state={'container':False,'image':False};calls=[]
 def answer(out=b'',code=0,err=b''):return types.SimpleNamespace(returncode=code,stdout=out,stderr=err)
 def docker(args,**kwargs):
  calls.append(args)
  if args[:2]==['run','-d']:
   if mode=='late-create':raise subprocess.TimeoutExpired('docker run',1)
   state['container']=True
   if mode in ('create-timeout','foreign-create'):raise subprocess.TimeoutExpired('docker run',1)
   return answer()
  if args[0]=='exec':return answer()
  if args[0]=='stop':return answer()
  if args[0]=='inspect':return answer(b'false')
  if args[0]=='commit':
   state['image']=mode!='late-commit'
   raise subprocess.TimeoutExpired('docker commit',1)
  if args[:2]==['container','inspect']:
   return answer(json.dumps({'anyswarm.evaluation':'foreign-label' if mode=='foreign-create' else 'owned-label'}).encode()) if state['container'] else answer(code=1,err=b'No such container: name')
  if args[:2]==['image','inspect']:
   return answer(json.dumps({'anyswarm.evaluation':'owned-label'}).encode()) if state['image'] else answer(code=1,err=b'No such image: name')
  if args[0]=='rm':state['container']=False;return answer()
  if args[:2]==['image','rm']:state['image']=False;return answer()
  if args[0]=='ps':return answer(candidate.container.encode() if state['container'] else b'')
  raise AssertionError(args)
 isolate.docker=docker
 with candidate:pass
 first=json.loads(json.dumps(candidate.report))
 ledger_path=root/'business-ownership.json'
 ledger=json.loads(ledger_path.read_text()) if ledger_path.exists() else None
 if mode.startswith('late-'):
  state['image' if mode=='late-commit' else 'container']=True
  candidate.__exit__()
 print(json.dumps({'first':first,'final':candidate.report,'state':state,'ledger':ledger,'calls':calls,
                   'container':candidate.container,'image':candidate.image}))
`], { encoding: 'utf8' }));

test('a created container is reconciled even when docker run loses its response', () => {
  const result = simulate('create-timeout');
  assert.equal(result.first.built, false);
  assert.equal(result.state.container, false);
  assert.equal(result.first.resourcesReleased, true);
  assert.ok(result.calls.some((args: string[]) => args[0] === 'rm' && args.includes(result.container)));
});

test('a published image is inspected and removed even when docker commit times out', () => {
  const result = simulate('commit-timeout');
  assert.equal(result.first.built, false);
  assert.equal(result.state.image, false);
  assert.equal(result.first.resourcesReleased, true);
  assert.ok(result.calls.some((args: string[]) => args[0] === 'image' && args[1] === 'rm' && args.includes(result.image)));
});

for (const kind of ['create', 'commit']) test(`a late ${kind} retains durable ownership until publication is reconciled`, () => {
  const result = simulate('late-' + kind);
  assert.equal(result.first.resourcesReleased, false);
  const name = kind === 'create' ? result.container : result.image;
  assert.ok(JSON.stringify(result.ledger).includes(name));
  assert.ok(result.first.ownership.unresolved.length > 0);
  assert.equal(result.final.resourcesReleased, true);
  assert.equal(result.final.ownership.unresolved.length, 0);
  assert.deepEqual(result.state, { container: false, image: false });
});


test('an ambiguous create never removes a foreign resource at the planned name', () => {
  const result = simulate('foreign-create');
  assert.equal(result.first.resourcesReleased, false);
  assert.equal(result.state.container, true);
  assert.equal(result.calls.some((args: string[]) => args[0] === 'rm'), false);
  assert.ok(result.first.ownership.unresolved.some((row: { reason: string }) => row.reason === 'ownership-mismatch'));
});
