import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const directory = fileURLToPath(new URL('.', import.meta.url));
const fixture = `
import base64,json,pathlib,shutil,tempfile
import receipt
from deployment import container_commands
from catalog import TASKS,audit_results,checker_identity,sha256
from freeze import freeze
c={'branches':{'a':{}},'expected':{'a/one','a/two'},'ignored':set(),'scored':{'a/one','a/two'}}
pins={'fixed':'reviewed input'}
receipt.input_identity=lambda root,task:pins
receipt.expected_tests=lambda root,task:c

def save(path,value):path.write_text(json.dumps(value)+'\\n')
def observation(code,out='',err=''):
 return {'exit':code,'timeout':False,'truncated':False,'stdoutBase64':base64.b64encode(out.encode()).decode(),'stderrBase64':base64.b64encode(err.encode()).decode()}
def make(root):
 source=root/'source';source.mkdir();(source/'compile.sh').write_text('#!/bin/sh\\nexit 2\\n')
 output=root/'evaluation';output.mkdir()
 frozen=freeze(source,output/'submission.tar.gz','pastel');save(output/'source-inventory.json',frozen)
 business=[]
 for case in TASKS['pastel']['cases']:
  obs=observation(1,'','invalid') if case.get('reject') else observation(case['exit'],case['stdout'])
  business.append({'id':case['id'],'passed':True,'observation':obs})
 save(output/'business-records.json',business)
 cleanup={'owner':'controlled-checker-fixture','containersRemaining':[],'imagesRemaining':[],'resourcesReleased':True};save(output/'cleanup.json',cleanup)
 (output/'business-build.stdout').write_bytes(b'');(output/'business-build.stderr').write_bytes(b'')
 save(output/'official-cleanup.json',{'containersRemaining':[],'imagesRemaining':[]})
 raw={'error_code':None,'test_branch_errors':{},'executable_hash':'1'*64,'test_branches':['a'],'test_results':[{'branch':'a','name':'one','status':'passed'},{'branch':'a','name':'two','status':'failure'}]}
 save(output/'evaluation-raw.json',raw)
 _,launch,_=container_commands('pastel',cleanup['owner'],['run','-d','--init','--name','programbench-123456abcdef','-w','/workspace','--cpus','2',
   '-e','PYTEST_XDIST_AUTO_NUM_WORKERS=2','-e','PYTEST_ADDOPTS=--max-worker-restart=4','--init',
   'programbench-compiled/'+TASKS['pastel']['instance']+':123456abcdef','sleep','2h'])
 save(output/'owned-docker.jsonl',launch)
 official={**audit_results(c,raw),'pytestWorkers':[2],'checker':checker_identity(),'rawSha256':sha256((output/'evaluation-raw.json').read_bytes()),'cleanupRechecked':True,'errorCode':None,'branchErrors':{},'executableSha256':'1'*64,'deployment':{'image':TASKS['pastel']['digest'],'supplemented':False}}
 report={'format':receipt.FORMAT,'kind':'candidate-evaluation','task':'pastel','checker':checker_identity(),'inputs':pins,
 'source':{k:v for k,v in frozen.items() if k!='inventory'},'businessBuild':{'built':True,'resourcesReleased':True,'cleanup':{'containersRemaining':[],'imagesRemaining':[]},'stdoutSha256':sha256(b''),'stderrSha256':sha256(b''),'executableSha256':'1'*64,'deployment':{'image':TASKS['pastel']['digest'],'supplemented':False}},
 'business':business,'businessPassed':True,'official':official,'resourcesReleased':True,'verified':True}
 save(output/'report.json',report);receipt.seal(output,report)
 return source,output,report

def reseal(output,report):
 save(output/'report.json',report);(output/'receipt-integrity.json').unlink();shutil.rmtree(output/'checker');receipt.seal(output,report)
`;
const run = (body: string) => JSON.parse(execFileSync('python3', ['-I', '-c',
  `import sys;sys.path.insert(0,${JSON.stringify(directory)})\n` + fixture + body], { encoding: 'utf8' }));

test('receipt recheck reconstructs source and separates business acceptance from a consistent failed build', () => {
  const result = run(`
with tempfile.TemporaryDirectory() as tmp:
 root=pathlib.Path(tmp);source,output,report=make(root)
 good=receipt.recheck(root,'pastel',source,output)
 report['businessBuild']['built']=False;report['businessBuild'].pop('executableSha256');report['business']=[];report['businessPassed']=False;report['verified']=False
 save(output/'business-records.json',[]);reseal(output,report)
 failed=receipt.recheck(root,'pastel',source,output)
 print(json.dumps({'good':good,'failed':failed}))
`);
  assert.equal(result.good.consistent, true);
  assert.equal(result.good.verified, true);
  assert.equal(result.good.businessCount, 3);
  assert.deepEqual(result.good.official, { verified: true, passed: 1, total: 2 });
  assert.equal(result.failed.consistent, true);
  assert.equal(result.failed.verified, false);
  assert.equal(result.failed.executionFailure, true);
  assert.equal(result.failed.built, false);
});

test('receipt recheck rejects changed observations, score, cleanup and source against sealed originals', () => {
  const result = run(`
results={}
for mode in ['business','score','cleanup','source','checker','legacy']:
 with tempfile.TemporaryDirectory() as tmp:
  root=pathlib.Path(tmp);source,output,report=make(root)
  if mode=='business':
   value=json.loads((output/'business-records.json').read_text());value[0]['passed']=False;save(output/'business-records.json',value)
  elif mode=='score':report['official']['passed']=9;save(output/'report.json',report)
  elif mode=='cleanup':save(output/'cleanup.json',{'owner':'controlled-checker-fixture','containersRemaining':['leftover'],'imagesRemaining':[],'resourcesReleased':False})
  elif mode=='source':(source/'compile.sh').write_text('changed source')
  elif mode=='checker':(output/'checker'/'freeze.py').write_text('changed checker snapshot')
  else:(output/'receipt-integrity.json').unlink()
  results[mode]=receipt.recheck(root,'pastel',source,output)
print(json.dumps(results))
`);
  for (const [mode, value] of Object.entries(result) as [string, any][]) {
    assert.equal(value.consistent, false, mode);
    assert.equal(value.verified, false, mode);
    assert.ok(value.failures.length, mode);
  }
  assert.ok(result.legacy.failures.includes('LEGACY_OR_INCOMPLETE_RECEIPT'));
  assert.ok(result.checker.failures.includes('CHECKER_SNAPSHOT_MISMATCH'));
});

test('receipt recheck rejects digest-correct but semantically false business, scoring and cleanup claims', () => {
  const result = run(`
results={}
for mode in ['business','score','cleanup','task']:
 with tempfile.TemporaryDirectory() as tmp:
  root=pathlib.Path(tmp);source,output,report=make(root)
  if mode=='business':
   report['business'][0]['observation']=observation(0,'wrong');save(output/'business-records.json',report['business'])
  elif mode=='score':report['official']['passed']=9
  elif mode=='cleanup':save(output/'cleanup.json',{'owner':'controlled-checker-fixture','containersRemaining':['leftover'],'imagesRemaining':[],'resourcesReleased':False})
  else:report['inputs']={'fixed':'substituted input'}
  reseal(output,report);results[mode]=receipt.recheck(root,'pastel',source,output)
print(json.dumps(results))
`);
  assert.ok(result.business.failures.includes('BUSINESS_DECISION_MISMATCH'));
  assert.ok(result.score.failures.includes('OFFICIAL_SCORE_MISMATCH'));
  assert.ok(result.cleanup.failures.includes('CLEANUP_DECISION_MISMATCH'));
  assert.ok(result.task.failures.includes('TASK_INPUT_IDENTITY_MISMATCH'));
});

test('recheck CLI exits zero for a consistent failure and nonzero for tampering without executing processes', () => {
  const result = run(`
import contextlib,io,subprocess
import run as cli
with tempfile.TemporaryDirectory() as tmp:
 root=pathlib.Path(tmp);source,output,report=make(root)
 report['businessBuild']['built']=False;report['businessBuild'].pop('executableSha256');report['business']=[];report['businessPassed']=False;report['verified']=False
 save(output/'business-records.json',[]);reseal(output,report)
 cli.upstream_root=lambda path:root
 def forbidden(*args,**kwargs):raise AssertionError('recheck must not execute processes')
 subprocess.run=forbidden;subprocess.check_output=forbidden
 def invoke():
  sys.argv=['run.py','recheck','--upstream',str(root),'--task','pastel','--source',str(source),'--output',str(output)]
  stream=io.StringIO()
  with contextlib.redirect_stdout(stream):
   try:cli.main()
   except SystemExit as error:code=error.code
  return {'code':code,'result':json.loads(stream.getvalue())}
 good=invoke();report['official']['passed']=999;save(output/'report.json',report);bad=invoke()
 print(json.dumps({'good':good,'bad':bad}))
`);
  assert.equal(result.good.code, 0);
  assert.equal(result.good.result.consistent, true);
  assert.equal(result.good.result.executionFailure, true);
  assert.equal(result.bad.code, 1);
  assert.equal(result.bad.result.consistent, false);
});

test('honestly recorded not-run cases keep the full denominator and remain a consistent incomplete evaluation', () => {
  const result = run(`
with tempfile.TemporaryDirectory() as tmp:
 root=pathlib.Path(tmp);source,output,report=make(root)
 raw=json.loads((output/'evaluation-raw.json').read_text());raw['test_results'][1]['status']='not_run';save(output/'evaluation-raw.json',raw)
 report['official'].update(audit_results(c,raw));report['official']['rawSha256']=sha256((output/'evaluation-raw.json').read_bytes());report['verified']=False
 reseal(output,report);print(json.dumps(receipt.recheck(root,'pastel',source,output)))
`);
  assert.equal(result.consistent, true);
  assert.equal(result.verified, false);
  assert.equal(result.executionFailure, true);
  assert.deepEqual(result.official, { verified: false, passed: 1, total: 2 });
});

test('honestly recorded checker image cleanup failure is consistent but cannot verify the candidate', () => {
  const result = run(`
with tempfile.TemporaryDirectory() as tmp:
 root=pathlib.Path(tmp);source,output,report=make(root)
 save(output/'official-cleanup.json',{'containersRemaining':[],'imagesRemaining':['owned-temporary-image']})
 report['official']['cleanupRechecked']=False;report['resourcesReleased']=False;report['verified']=False
 save(output/'cleanup.json',{'owner':'controlled-checker-fixture','containersRemaining':[],'imagesRemaining':['owned-temporary-image'],'resourcesReleased':False})
 reseal(output,report);print(json.dumps(receipt.recheck(root,'pastel',source,output)))
`);
  assert.equal(result.consistent, true);
  assert.equal(result.verified, false);
  assert.equal(result.executionFailure, true);
});

test('digest-correct substitutions of official binary and error metadata are rejected', () => {
  const result = run(`
results={}
for field,value in [('executableSha256','9'*64),('errorCode','invented'),('branchErrors',{'a':['invented']})]:
 with tempfile.TemporaryDirectory() as tmp:
  root=pathlib.Path(tmp);source,output,report=make(root)
  report['official'][field]=value;reseal(output,report)
  results[field]=receipt.recheck(root,'pastel',source,output)
print(json.dumps(results))
`);
  for (const value of Object.values(result) as any[]) {
    assert.equal(value.consistent, false);
    assert.ok(value.failures.includes('OFFICIAL_METADATA_MISMATCH'));
  }
});

test('a digest-correct substitution of the deployed evaluator base is rejected', () => {
  const result = run(`
with tempfile.TemporaryDirectory() as tmp:
 root=pathlib.Path(tmp);source,output,report=make(root)
 report['official']['deployment']['image']='sha256:'+'9'*64
 reseal(output,report);print(json.dumps(receipt.recheck(root,'pastel',source,output)))
`);
  assert.equal(result.consistent, false);
  assert.ok(result.failures.includes('OFFICIAL_DEPLOYMENT_MISMATCH'));
});

test('recheck rejects substituted pytest controls even after resealing the launch journal', () => {
  const result = run(`
results={}
for mode in ['collection','workers','resources','missing','duplicate','serialOnly','report']:
 with tempfile.TemporaryDirectory() as tmp:
  root=pathlib.Path(tmp);source,output,report=make(root)
  journal=output/'owned-docker.jsonl'
  if mode=='collection':journal.write_text(journal.read_text().replace('testpaths=eval/tests','testpaths=.'))
  if mode=='workers':journal.write_text(journal.read_text().replace('NUM_WORKERS=2','NUM_WORKERS=4'))
  if mode=='resources':journal.write_text(journal.read_text().replace('--memory=4g','--memory=8g'))
  if mode=='missing':journal.write_text('');report['official']['pytestWorkers']=[]
  if mode=='duplicate':journal.write_text(journal.read_text()*2);report['official']['pytestWorkers']=[2,2]
  if mode=='serialOnly':journal.write_text(journal.read_text().replace('NUM_WORKERS=2','NUM_WORKERS=1'));report['official']['pytestWorkers']=[1]
  if mode=='report':report['official']['pytestWorkers']=[4]
  reseal(output,report);results[mode]=receipt.recheck(root,'pastel',source,output)
print(json.dumps(results))
`);
  for (const [mode, value] of Object.entries(result) as [string, any][]) {
    assert.equal(value.consistent, false, mode);
    assert.ok(value.failures.includes('OFFICIAL_LAUNCH_MISMATCH'), mode);
  }
});
