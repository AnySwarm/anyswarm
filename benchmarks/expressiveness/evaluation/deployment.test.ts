import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

// Capture argv at the Docker boundary of the real, private evaluator launcher.
// These checks need neither Docker nor pytest in the unit-test environment.
function launches(task: string) {
  return JSON.parse(execFileSync('python3', ['-I', '-B', '-c', `
import sys;sys.path.insert(0,${JSON.stringify(import.meta.dirname)})
import json,os,pathlib,subprocess,tempfile
from unittest.mock import patch
import run
task=${JSON.stringify(task)}
execute=subprocess.run
with tempfile.TemporaryDirectory() as directory:
 root=pathlib.Path(directory)
 client=root/'docker'
 client.write_text('#!'+sys.executable+'\\nimport json,sys\\nprint(json.dumps(sys.argv[1:]))\\n')
 client.chmod(0o700)
 calls={}
 def official(cmd,*,env,**kwargs):
  env['PATH']=directory+os.pathsep+env['PATH']
  def invoke(name,args):
   result=execute([env['PROGRAMBENCH_DOCKER_EXECUTABLE'],*args],env=env,capture_output=True)
   calls[name]=json.loads(result.stdout) if result.returncode==0 else None
  def launch(name,image,workers,cpus='2'):
   invoke(name,['run','-d','--init','--name','programbench-'+name,'-w','/workspace','--cpus',cpus,
       '-e','PYTEST_XDIST_AUTO_NUM_WORKERS='+workers,'-e','PYTEST_ADDOPTS=--max-worker-restart=4','--init',image,'sleep','2h'])
  branch='programbench-compiled/'+run.TASKS[task]['instance']+':123456abcdef'
  launch('compile','anyswarm-evaluation-cleanroom:123456abcdef1234','2')
  launch('branch',branch,'2')
  launch('serial',branch,'1')
  launch('unknown',branch,'9')
  launch('overQuota',branch,'2','4')
  invoke('exec',['exec','worker','bash','-c','pytest --reruns=2 --reruns-delay=1'])
  return subprocess.CompletedProcess(cmd,0,b'{"verified":false}',b'')
 with patch.object(run.subprocess,'run',official),patch.object(run,'docker',return_value=subprocess.CompletedProcess([],0,b'',b'')):
  run.full_evaluation(root,task,root/'source',root,'owned')
 print(json.dumps(calls))
`], { encoding: 'utf8' })) as Record<string, string[]>;
}

test('only test containers collect the pinned branch suite, including implicit pytest discovery', () => {
  const command = launches('pastel');
  const opts = command.branch.find(arg => arg.startsWith('PYTEST_ADDOPTS='));
  assert.match(opts!, /(?:^| )-o testpaths=eval\/tests(?: |$)/);
  assert.ok(opts!.includes('--confcutdir=/workspace/eval'));
  assert.ok(opts!.includes('-c /dev/null'));
  // JUnit paths from scripts that cd into eval/ must keep their original prefix.
  assert.ok(opts!.split(' ').includes('--rootdir=.'));
  assert.ok(command.branch.includes('/workspace/eval/tests:rw,nosuid,nodev'));
  assert.ok(command.branch.includes('PYTEST_XDIST_AUTO_NUM_WORKERS=2'));
  assert.ok(command.compile.includes('PYTEST_ADDOPTS=--max-worker-restart=4'));
  assert.ok(!command.compile.includes('--tmpfs'));
  assert.deepEqual(command.exec, ['exec', 'worker', 'bash', '-c', 'pytest --reruns=2 --reruns-delay=1']);
});

test('Pandoc overlaps retry delays within the existing quota and preserves serial crash recovery', () => {
  const command = launches('pandoc');
  assert.ok(command.branch.includes('PYTEST_XDIST_AUTO_NUM_WORKERS=4'));
  assert.ok(command.serial.includes('PYTEST_XDIST_AUTO_NUM_WORKERS=1'));
  assert.ok(command.compile.includes('PYTEST_XDIST_AUTO_NUM_WORKERS=2'));
  assert.equal(command.unknown, null);
  assert.equal(command.overQuota, null);
  for (const args of [command.compile, command.branch, command.serial]) {
    assert.equal(args[args.indexOf('--cpus') + 1], '2');
    for (const limit of ['--memory=4g', '--pids-limit=512', '--network=none', '--pull=never',
      '--security-opt=no-new-privileges', 'anyswarm.evaluation=owned']) assert.ok(args.includes(limit));
  }
  assert.ok(launches('fd').branch.includes('PYTEST_XDIST_AUTO_NUM_WORKERS=2'));
});
