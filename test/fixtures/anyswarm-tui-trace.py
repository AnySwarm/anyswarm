"""Follow multiple finished Runs and an explicit Trace directory in the same PTY."""

import json
import os
from pathlib import Path
import re
import sys
import urllib.error
import urllib.request

from anyswarm_terminal import Terminal

cli, scratch = sys.argv[1:]
base = Path(scratch)
project = base / 'project'
project.mkdir()
(project / 'fixture.mjs').write_text("""
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
export const slashActions = { begin: ({cwd, args}) => ({kind:'start-run', cwd, prompt:args}) };
export default { apiVersion: 1, id: 'trace-root', lifetimes: ['interactive'], async run(context) {
  const runtimeId = context.input.prompt;
  await writeFile(join(context.outputDir, 'runtime.json'), JSON.stringify({ runtimeId, agents: [] }));
  if (runtimeId === 'FIRST') context.emit({kind:'trace.request', runDirectory:context.outputDir});
  return { outcome: 'completed', reason: 'finished-' + runtimeId, artifacts: [], cleanup: { status: 'complete' } };
} };
""")
explicit = base / 'other-records'
explicit.mkdir()
(explicit / 'runtime.json').write_text(json.dumps(dict(runtimeId='EXPLICIT', agents=[])))
env = {**os.environ, 'TERM': 'xterm-256color', 'XDG_CONFIG_HOME': str(base / 'config'),
       'XDG_STATE_HOME': str(base / 'state')}

with Terminal([cli, '-u', './fixture.mjs'], project, env, rows=35, columns=100) as term:
    def trace(command):
        term.submit(command)
        term.wait('Trace Viewer http://127.0.0.1:')
        url = re.findall(rb'Trace Viewer (http://127\.0\.0\.1:\d+)', term.output)[-1].decode()
        with urllib.request.urlopen(url + '/api/runs', timeout=3) as response:
            runtimes = {run['runtimeId'] for run in json.load(response)['runs']}
        return url, runtimes

    term.wait('ready. Enter a prompt')
    term.submit('/begin FIRST')
    milestones = {b'finished-FIRST', b'Live Trace URL http://127.0.0.1:'}
    while milestones:
        milestones.remove(term.wait_any(milestones))
    live_url = re.findall(rb'Live Trace URL (http://127\.0\.0\.1:\d+)', term.output)[-1].decode()
    with urllib.request.urlopen(live_url + '/api/runs', timeout=3) as response:
        assert {run['runtimeId'] for run in json.load(response)['runs']} == {'FIRST'}
    first_url, runtimes = trace('/trace')
    assert runtimes == {'FIRST'}, runtimes

    term.submit('SECOND')
    term.wait('finished-SECOND')
    url, runtimes = trace('/trace')
    assert runtimes == {'FIRST', 'SECOND'}, runtimes
    assert url == first_url

    url, runtimes = trace('/trace ../other-records')
    assert runtimes == {'EXPLICIT'}, runtimes
    assert url != first_url
    try:
        with urllib.request.urlopen(first_url + '/api/runs', timeout=1):
            raise AssertionError('The previous Trace Viewer was still listening')
    except urllib.error.URLError as error:
        assert isinstance(error.reason, ConnectionRefusedError), error
    term.submit('/quit')
    term.finish(0)

print('Trace Viewer showed both default Runs and honored an explicit directory after opening.')
