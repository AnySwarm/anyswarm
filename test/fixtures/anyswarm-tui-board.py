"""Observe two actual SQLite commits through the installed SDK and TUI."""
import json
import os
from pathlib import Path
import sys
from anyswarm_terminal import Terminal

cli, base, harness = sys.argv[1:]
base = Path(base)
env = {**os.environ, 'TERM': 'xterm-256color', 'XDG_CONFIG_HOME': str(base/'configuration')}
workspace = base / 'workspace'
workspace.mkdir()
with Terminal([cli, '--harness', harness, '--mode', 'tui', '--prompt', 'Watch the persistent Board',
               '--output-dir', str(base/'runs')], workspace, env, rows=32, columns=120) as term:
    term.wait('Committed entries 0')
    for count, finding in [(1, 'First independently committed finding'), (2, 'Second independently committed finding')]:
        term.submit(finding)
        term.wait('Committed entries ' + str(count))
    term.submit('/stop')
    term.wait('Cleanup complete')
    term.submit('/quit')
    term.finish(1)
reports = list((base/'runs').rglob('project-run.json'))
assert len(reports) == 1
report = json.loads(reports[0].read_text())
assert report['result']['business']['committed'] == 2, report
assert report['cleanup']['status'] == 'complete', report
assert report['cleanup']['receipt']['agents'] == [], 'the live Board demo must not allocate an Agent'
print('Live Board streamed counts 0, 1 and 2 during the Run, with complete cleanup and zero Agents')
