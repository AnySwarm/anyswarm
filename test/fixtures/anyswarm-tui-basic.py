"""Exercise the streaming composer through a real Linux PTY."""
import json
import os
from pathlib import Path
import re
import sys
import urllib.request
from anyswarm_terminal import Terminal, ENTER, INTERRUPT, DOWN

cli, example_directory = sys.argv[1:]
base = Path(example_directory)
env = {**os.environ, 'TERM': 'xterm-256color', 'XDG_CONFIG_HOME': str(base / 'config'),
       'XDG_STATE_HOME': str(base / 'state')}


def resize_and_read_screen(term, rows, columns):
    term.mark = len(term.output)
    term.resize(rows, columns)
    term.wait(b'\x1b[2J')
    start = term.mark
    end = b'\x1b[?2026l'
    term.wait(end)
    frame = bytes(term.output[start:term.mark - len(end)]).decode()
    screen = [''] * rows
    for row, line in re.findall(r'\x1b\[(\d+);1H\x1b\[2K([^\r\n]*?)(?=\x1b\[\d+;\d+H|$)', frame):
        screen[int(row) - 1] = re.sub(r'\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]', '', line).rstrip()
    return screen


with Terminal([cli], base, env, rows=18, columns=60) as term:
    term.wait('anyswarm')
    term.wait('Choose a Harness with /use')
    term.submit('/help')
    term.wait('/autoresearch')
    term.key(INTERRUPT)
    term.finish(0)

fixture = base / 'fixture.mjs'
fixture.write_text("""
export const slashActions = { ping: ({args}) => 'ACTION_' + args };
export default { apiVersion: 1, id: 'terminal-fixture', input: true, questions: true, lifetimes: ['interactive'],
 inputDescriptor: { description:'Next task', schema:{type:'string'}, commands:['/echo'] },
 async run(context) {
   const inputs = [], controls = [];
   const root = '6aa4f68d-0dd6-4d57-af79-33b79be9368d';
   const members = [
     {id:root, profile:'lead', status:'running'},
     {id:'/root/worker-1', parentId:root, profile:'editor', status:'running'},
     {id:'/root/worker-2', parentId:root, profile:'editor', status:'idle'},
     {id:'/root/finished', parentId:root, profile:'reviewer', status:'closed'},
   ];
   const unregister = context.registerAgentControls({
     runtime: { list: async () => members, onEvent: () => () => {} },
     capabilities: {
       send: { supported:true, text:true, modes:['steer','followUp'] },
       stop: { supported:true }, interrupt: { supported:true },
     },
     handlers: Object.fromEntries(['send','stop','interrupt'].map(operation => [operation, (id, payload) => {
       controls.push({operation, id, payload});
       context.emit({kind:'control', agentId:id, summary:operation + '_DONE'});
       return {status:'accepted'};
     }])),
   });
   const finish = Promise.withResolvers();
   context.registerInput(value => {
     if (value === '/finish') { finish.resolve(); return {status:'accepted'}; }
     inputs.push(value);
     context.emit({kind:'input', summary:'INPUT_' + inputs.length});
     return {status:'queued'};
   });
   context.markRunning();
   context.updateStatus({business:{summary:'PTY_RUNNING'}});
   context.emit({kind:'agent', event:{type:'session', agentId:root, event:{type:'textDelta', messageId:'m', delta:'STREAM_LIVE'}}});
   context.emit({kind:'agent', event:{type:'session', agentId:root, event:{
     type:'messageEnd', messageId:'tool', message:{role:'toolResult', content:'RAW_TOOL_OUTPUT_MUST_STAY_IN_TRACE'},
   }}});
   const source = { id:'work', signal:context.signal, agentId:root };
   const ask = (id, kind, text, options) => context.askUser({ requestId:id, questionId:id, kind, text, options, agentId:root }, source);
   const answers = [
     await ask('go','confirm','May I run the checks?'),
     await ask('no','confirm','May I repeat the checks?'),
     await ask('deny','confirm','May I make another change?'),
     await ask('pick','choice','Which lane?', [{id:'left',label:'Left lane'}, {id:'right',label:'Right lane'}]),
     await ask('note','text','Describe the change.'),
   ];
   context.emit({kind:'decision', summary:'ANSWERS_DONE'});
   await finish.promise;
   unregister();
   return {outcome:'completed',reason:'fixture-finished',result:{prompt:context.input.prompt, inputs, answers, controls},artifacts:[],cleanup:{status:'complete'}};
 }
};
""")
with Terminal([cli, '-u', str(fixture), '--output-dir', str(base/'runs')], base, env, rows=32, columns=100) as term:
    term.wait('ready. Enter a prompt')
    term.submit('/ping demo')
    term.wait('ACTION_demo')
    term.submit('第一轮 👩‍💻')
    term.wait('PTY_RUNNING')
    term.wait('STREAM_LIVE')
    term.wait('Decision #go')
    term.wait('May I run the checks?')
    with Terminal([cli], base, env, rows=24, columns=100) as observer:
        observer.wait('Choose a Harness with /use')
        observer.key(b'\x1b[D')
        observer.wait('Local instances')
        observer.wait('terminal-fixture')
        observer.wait('Foreground · running')
    term.submit('/approve wrong-id')
    term.wait('No pending confirmation with that ID.')
    draft = '/approve go Keep the current command examples and verify the Linux package.'
    term.paste(draft)
    term.key(b'\x1b[1;3C')
    term.wait('Agents in this Run')
    term.wait('finished')
    term.key(ENTER)
    term.wait('Agent 6aa4f68d-0dd6-4d57-af79-33b79be9368d')
    term.wait('t Target')
    term.wait('STREAM_LIVE')
    term.key(b'\x1b')
    for rows, columns in [(12, 52), (7, 40), (32, 100)]:
        screen = resize_and_read_screen(term, rows, columns)
        assert 'running' in screen[0] and '1 pending' in screen[0], screen
        boundary = next((index for index, line in enumerate(screen) if '] >' in line and '─' in line), -1)
        assert boundary > 1, screen
        draft_lines = [line.strip() for line in screen[boundary + 1:]
                       if line.strip(' ─') and 'Local instances' not in line]
        assert ' '.join(draft_lines) == draft, screen
        assert len(draft_lines) == (2 if columns < 80 else 1), screen
        if rows >= 12:
            assert any('May I run the checks?' in line for line in screen[3:boundary]), screen
    term.key(ENTER)
    term.wait('May I repeat the checks?')
    term.submit('/n')
    term.wait('May I make another change?')
    term.submit('/reject keep the previous change')
    term.wait('Left lane')
    term.submit('/reply left')
    term.wait('Describe the change.')
    term.submit('/reply note 改好了')
    term.wait('ANSWERS_DONE')
    for number, message in enumerate(['第二轮', '第三轮', '/echo raw arguments'], 1):
        term.submit(message)
        term.wait('INPUT_' + str(number))
    term.submit('/agents')
    term.wait('worker-2')
    term.key(DOWN + ENTER)
    term.wait('Target @worker-1')
    term.submit('locked target')
    term.wait('send_DONE')
    term.key(INTERRUPT)
    term.wait('interrupt_DONE')
    term.submit('/target main')
    term.wait('Target main')
    term.submit('@worker-2 directly steered')
    term.wait('send_DONE')
    term.submit('/to worker-2 --follow-up after that')
    term.wait('send_DONE')
    term.submit('/stop worker-1')
    term.wait('stop_DONE')
    term.submit('/trace')
    term.wait('Trace Viewer http://127.0.0.1:')
    urls = re.findall(rb'http://127\.0\.0\.1:\d+', term.output)
    assert urls
    with urllib.request.urlopen(urls[-1].decode(), timeout=3) as page:
        assert page.status == 200
    term.submit('/finish')
    term.wait('Cleanup complete')
    term.submit('/quit')
    term.finish(0)
    assert b'RAW_TOOL_OUTPUT_MUST_STAY_IN_TRACE' not in term.output
reports = list((base/'runs').rglob('project-run.json'))
assert len(reports) == 1, reports
report = json.loads(reports[0].read_text())
manifest = json.loads((reports[0].parent / 'initial-files.json').read_text())
assert all(not entry['path'].startswith('state/anyswarm/instances/') for entry in manifest), manifest
assert report['initial']['excludedOutputDirectory'] == 'runs/' + report['runId'], report['initial']
result = report['result']
assert result['prompt'] == '第一轮 👩‍💻', result
assert result['inputs'] == ['第二轮', '第三轮', '/echo raw arguments'], result
assert result['answers'] == [True, False, False, 'left', '改好了'], result
assert [(entry['operation'], entry['id']) for entry in result['controls']] == [
    ('send', '/root/worker-1'), ('interrupt', '/root/worker-1'),
    ('send', '/root/worker-2'), ('send', '/root/worker-2'), ('stop', '/root/worker-1'),
], result
assert [entry['payload']['options']['mode'] for entry in result['controls'] if entry['operation'] == 'send'] == ['steer', 'steer', 'followUp'], result
assert report['cleanup']['status'] == 'complete'
print('PTY stream, live resize with a pending decision and unsent draft, Unicode paste, targeted controls, Trace HTTP, cleanup and terminal restoration passed')

with Terminal([cli], base, env, rows=24, columns=100) as observer:
    observer.wait('Choose a Harness with /use')
    observer.key(b'\x1b[D')
    observer.wait('Local instances')
    observer.wait('terminal-fixture')
    observer.wait('Foreground · completed')
