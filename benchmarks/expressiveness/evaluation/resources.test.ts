import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
const directory = fileURLToPath(new URL('.', import.meta.url));
const python = (script: string) => JSON.parse(execFileSync('python3', ['-I', '-c',
  `import sys;sys.path.insert(0,${JSON.stringify(directory)})\n` + script], { encoding: 'utf8' }));

test('candidate cleanup detects an image that survived removal even when no container remains', () => {
  const result = python(`
import json,pathlib,tempfile,types
import isolate
with tempfile.TemporaryDirectory() as tmp:
 root=pathlib.Path(tmp);candidate=isolate.BuiltCandidate('pastel',root/'source.tar.gz',root,'owned')
 candidate.created=True;candidate.committed=True;candidate.report={'built':True}
 isolate.docker=lambda *a,**kw:types.SimpleNamespace(returncode=0,stdout=b'',stderr=b'')
 candidate.__exit__();print(json.dumps(candidate.report))
`);
  assert.equal(result.resourcesReleased, false);
  assert.equal(result.cleanup.imagesRemaining.length, 1);
});

test('an adoption probe cannot pass when a build image is left behind', () => {
  const result = python(`
import json,pathlib,tempfile
import run
from isolate import HARNESS
obs=lambda text:{'exit':0,'timeout':False,'truncated':False,'stdoutBase64':text,'stderrBase64':''}
class Candidate:
 def __init__(self,task,archive,output,label):self.label=label;self.report={'built':True,'resourcesReleased':False}
 def __enter__(self):return self
 def __exit__(self,*args):self.report['cleanup']={'containersRemaining':[],'imagesRemaining':['owned-image']}
 def run(self,*args):return obs('d3Jvbmc=' if self.label.endswith('-before') else 'cmlnaHQ=')
run.BuiltCandidate=Candidate;run.execute=lambda *a,**kw:obs('cmlnaHQ=')
with tempfile.TemporaryDirectory() as tmp:
 root=pathlib.Path(tmp)
 for name in ['before','after','output']:(root/name).mkdir()
 for name in ['before','after']:(root/name/'compile.sh').write_text('#!/bin/sh\\nexit 2\\n')
 print(json.dumps(run.probe('pastel',root/'before',root/'after',[],'',root/'output')))
`);
  assert.equal(result.before.matches, false);
  assert.equal(result.after.matches, true);
  assert.equal(result.resourcesReleased, false);
  assert.equal(result.verified, false);
});

test('a Docker inspection failure cannot stand in for proof that an image is absent', () => {
  const result = python(`
import json,types
import isolate
isolate.docker=lambda *a,**kw:types.SimpleNamespace(returncode=1,stdout=b'',stderr=b'Cannot connect to the Docker daemon')
try:isolate.image_exists('owned-image');failed=False
except RuntimeError:failed=True
isolate.docker=lambda *a,**kw:types.SimpleNamespace(returncode=1,stdout=b'',stderr=b'Error response from daemon: No such image: owned-image')
print(json.dumps({'unavailableRejected':failed,'missing':isolate.image_exists('owned-image')}))
`);
  assert.deepEqual(result, { unavailableRejected: true, missing: false });
});
