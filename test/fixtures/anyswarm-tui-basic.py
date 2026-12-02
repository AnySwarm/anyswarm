"""Real Linux PTY checks against the installed candidate or compiled CLI."""
import json
import os
from pathlib import Path
import sys
from anyswarm_terminal import Terminal, F5, F8, ENTER, INTERRUPT, DOWN

cli = sys.argv[1]
base = Path(sys.argv[2])
env = {**os.environ, 'TERM': 'xterm-256color', 'XDG_CONFIG_HOME': str(base / 'config')}
with Terminal([cli], base, env, rows=18, columns=60) as term:
    term.wait('Choose an application')
    term.wait('Code')
    term.wait('AutoResearch')
    term.wait('Personal')
    term.key(INTERRUPT)
    term.finish(0)

fixture = base / 'fixture.mjs'
fixture.write_text('''
export default { apiVersion: 1, id: 'terminal-fixture', input: true, lifetimes: ['interactive'],
 inputDescriptor: { description:'Next task', schema:{type:'string'} },
 async run(context) {
   const inputs = [];
   const changed = () => context.updateStatus({ business:{ inputs, marker:'PTY_RUNNING' } });
   context.registerInput(value => { inputs.push(value); changed(); return {status:'queued'}; });
   context.markRunning(); changed();
   await new Promise(resolve => context.signal.addEventListener('abort', resolve, {once:true}));
   return {outcome:'cancelled',reason:'stopped',result:{inputs},artifacts:[],cleanup:{status:'complete'}};
 }
};
''')
with Terminal([cli, '--harness', str(fixture), '--lifetime', 'interactive', '--output-dir', str(base/'runs')], base, env) as term:
    term.wait('Ready.')
    term.key(F5)
    term.wait('Initial prompt')
    term.paste('第一轮 👩‍💻')
    term.key(ENTER)
    term.wait('PTY_RUNNING')
    for message in ['第二轮', '第三轮']:
        term.key(F5)
        term.wait('Next task')
        term.paste(message)
        term.key(ENTER)
        term.wait(message)
    term.key(F8)
    term.wait('Stop the whole Run?')
    term.key(DOWN)
    term.key(ENTER)
    term.wait('Run finished.')
    term.key(INTERRUPT)
    term.finish(1)
reports = list((base/'runs').rglob('project-run.json'))
assert reports, 'terminal Run must save a report'
report = json.loads(reports[0].read_text())
assert report['result']['inputs'] == ['第二轮', '第三轮'], report
print('PTY selector, Unicode paste, continuous input, cleanup and terminal restoration passed')
