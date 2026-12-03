"""Check interactive task status independently from Session shutdown in a real PTY."""
import os
import json
from pathlib import Path
import signal
import sys

from anyswarm_terminal import Terminal

cli, directory = sys.argv[1:]
base = Path(directory)
env = {**os.environ, 'TERM': 'xterm-256color', 'XDG_CONFIG_HOME': str(base/'config')}
fixture = base/'interactive.mjs'
fixture.write_text("""
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
export default { apiVersion: 1, id: 'interactive-exit', lifetimes: ['interactive'], async run(context) {
  const scenario = context.input.prompt;
  context.markRunning();
  const business = scenario === 'nested' ? {detail:{exitCode:0}} :
    ['active','legacy'].includes(scenario) ? {} : {exitCode:scenario === 'failed' ? 1 : 0};
  context.updateStatus({business});
  context.emit({kind:'task',summary:'TASK_FINISHED_AND_IDLE'});
  await new Promise(resolve => context.signal.addEventListener('abort', resolve, {once:true}));
  if (scenario === 'report-save') await mkdir(join(context.outputDir, 'project-run.json'));
  return {outcome:scenario === 'run-failed' ? 'failed' : 'cancelled',
    reason:scenario === 'business-failed' ? 'HARNESS_BUSINESS_FAILED' : 'cancelled',artifacts:[],
    cleanup:{status:scenario === 'pending' ? 'pending' : 'complete'},
    ...(scenario === 'export-failed' ? {export:{status:'failed'}} : {})};
} };
""")
for scenario, expected in [('success', 0), ('nested', 0), ('failed', 1), ('active', 1), ('legacy', 1),
                           ('pending', 1), ('run-failed', 1), ('business-failed', 1), ('export-failed', 1),
                           ('report-save', 1), ('signal', 143), ('stop', 1)]:
    reports = base/scenario
    with Terminal([cli, '-u', str(fixture), scenario, '--output-dir', str(reports)],
                  base, env, rows=24, columns=100) as term:
        term.wait('TASK_FINISHED_AND_IDLE')
        if scenario == 'signal':
            term.process.send_signal(signal.SIGTERM)
        else:
            if scenario == 'stop':
                term.submit('/stop')
                term.wait('Cleanup complete')
            term.submit('/quit')
        term.finish(expected)
        restored = term.output.split(b'\x1b[?1049l')[-1]
        if expected == 0:
            assert b'Run ended' in restored
            assert b'Cleanup complete' in restored
            assert f'Report {reports}/'.encode() in restored
            saved = json.loads(next(reports.rglob('project-run.json')).read_text())
            assert saved['outcome'] == 'cancelled'
            assert saved['stopReason'] == 'terminal-exit'

print('Interactive task success, failures, active cancellation, pending cleanup, exports, reports and signals preserved exit statuses')
