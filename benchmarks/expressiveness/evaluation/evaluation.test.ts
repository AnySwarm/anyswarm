import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = fileURLToPath(new URL('.', import.meta.url));
const python = (script: string) => execFileSync('python3', ['-I', '-c',
  `import sys;sys.path.insert(0,${JSON.stringify(root)})\n` + script], { encoding: 'utf8' });

test('independent score audit preserves the denominator and rejects missing or duplicate records', () => {
  const report = JSON.parse(python(`
import json
from catalog import audit_results
c={'expected':{'a/one','a/two','a/ignored'},'ignored':{'a/ignored'},'scored':{'a/one','a/two'},'branches':{'a':{}}}
r={'test_branches':['a'],'test_results':[{'branch':'a','name':'one','status':'passed'},{'branch':'a','name':'two','status':'failure'},{'branch':'a','name':'ignored','status':'passed'}]}
good=audit_results(c,r)
missing=audit_results(c,{**r,'test_results':r['test_results'][:1]})
duplicate=audit_results(c,{**r,'test_results':r['test_results']+[r['test_results'][0]]})
unexpected=audit_results(c,{**r,'test_results':r['test_results']+[{'branch':'a','name':'invented','status':'passed'}]})
print(json.dumps({'good':good,'missing':missing,'duplicate':duplicate,'unexpected':unexpected}))
`));
  assert.equal(report.good.verified, true);
  assert.equal(report.good.denominator, 2);
  assert.equal(report.good.passed, 1);
  assert.equal(report.good.score, 0.5);
  assert.equal(report.missing.denominator, 2);
  assert.ok(report.missing.failures.includes('MISSING_TESTS'));
  assert.ok(report.duplicate.failures.includes('DUPLICATE_TESTS'));
  assert.ok(report.unexpected.failures.includes('UNEXPECTED_TESTS'));
});

test('source freeze excludes generated executable and Git while rejecting links and changed inputs', () => {
  const report = JSON.parse(python(`
import json,pathlib,tempfile
from freeze import freeze
from catalog import TASKS,sha256
with tempfile.TemporaryDirectory() as tmp:
 root=pathlib.Path(tmp);source=root/'source';source.mkdir();(source/'compile.sh').write_text('#!/bin/sh\\nexit 0\\n');(source/'code.py').write_text('print(1)\\n');(source/'executable').write_text('old binary');(source/'.git').mkdir();(source/'.git'/'config').write_text('private')
 first=freeze(source,root/'first.tar.gz','pastel');second=freeze(source,root/'second.tar.gz','pastel')
 (source/'code.py').write_text('print(2)\\n');changed=freeze(source,root/'changed.tar.gz','pastel')
 TASKS['pandoc']['reference_hashes']=[sha256((source/'code.py').read_bytes())]
 try:freeze(source,root/'reference.tar.gz','pandoc');reference=False
 except ValueError:reference=True
 (source/'link').symlink_to(source/'code.py')
 try:freeze(source,root/'bad.tar.gz','pastel');bad=False
 except ValueError:bad=True
 print(json.dumps({'same':first['sha256']==second['sha256'],'files':list(first['inventory']),'rejectLink':bad,'changed':changed['sha256']!=first['sha256'],'rejectReference':reference}))
`));
  assert.equal(report.same, true);
  assert.deepEqual(report.files, ['code.py', 'compile.sh']);
  assert.equal(report.rejectLink, true);
  assert.equal(report.changed, true);
  assert.equal(report.rejectReference, true);
});

test('business checks reject timeout, truncation and a successful invalid-input answer', () => {
  const report = JSON.parse(python(`
import base64,json
from isolate import check_case
from catalog import TASKS
def observation(code,out='',err='',**other):return {'exit':code,'stdoutBase64':base64.b64encode(out.encode()).decode(),'stderrBase64':base64.b64encode(err.encode()).decode(),**other}
good=observation(0,'#ff0000\\n');reject=TASKS['pastel']['cases'][2]
print(json.dumps({'format':check_case(good,TASKS['pastel']['cases'][0]),'timeout':check_case({**good,'timeout':True},TASKS['pastel']['cases'][0]),'truncated':check_case({**good,'truncated':True},TASKS['pastel']['cases'][0]),'reject':check_case(observation(1,'','invalid'),reject),'fakeReject':check_case(observation(0,'#ffffff\\n'),reject)}))
`));
  assert.deepEqual(report, { format: true, timeout: false, truncated: false, reject: true, fakeReject: false });
});

test('a deterministic frozen submission can be repackaged as a Python zip application', () => {
  python(`
import tempfile,tarfile,zipapp,pathlib,zipfile
from freeze import freeze
with tempfile.TemporaryDirectory() as tmp:
 root=pathlib.Path(tmp)
 source=root/'source'
 (source/'src').mkdir(parents=True)
 (source/'compile.sh').write_text('python3 -m zipapp src -o executable')
 (source/'src'/'__main__.py').write_text('print(1)')
 freeze(source,root/'source.tar.gz','pastel')
 with tarfile.open(root/'source.tar.gz') as bundle:
  bundle.extractall(root/'build',filter='data')
 zipapp.create_archive(root/'build'/'src', root/'app.pyz')
 with zipfile.ZipFile(root/'app.pyz') as app:
  assert app.read('__main__.py')==b'print(1)'
`);
});
