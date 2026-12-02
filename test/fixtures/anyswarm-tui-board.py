"""Observe two actual SQLite commits through the installed SDK and TUI."""
import json
import os
from pathlib import Path
import sys
from anyswarm_terminal import Terminal, F5, F8, ENTER, DOWN, INTERRUPT

cli, base, harness = sys.argv[1:]
base = Path(base)
env = {**os.environ, 'TERM': 'xterm-256color', 'XDG_CONFIG_HOME': str(base/'configuration')}
workspace = base / 'workspace'
workspace.mkdir()
with Terminal([cli, '--harness', harness, '--mode', 'tui', '--prompt', 'Watch the persistent Board',
               '--output-dir', str(base/'runs')], workspace, env, rows=32, columns=120) as term:
    term.wait('Ready.')
    term.key(F5)
    term.wait('Initial prompt')
    term.key(ENTER)
    term.wait('Commit a finding to the Board')
    term.key(b'\x1b[23~')
    term.wait('Live Services')
    term.wait('Committed entries  0')
    term.wait('Recent entries')
    term.wait('ID | Committed at')
    for count, finding in [(1, 'First independently committed finding'), (2, 'Second independently committed finding')]:
        term.key(F5)
        term.wait('Commit a finding to the Board')
        term.paste(finding)
        term.key(ENTER)
        term.wait('Committed entries  ' + str(count))
        term.wait(str(count) + ' | ')
    term.key(F8)
    term.wait('Stop the whole Run?')
    term.key(DOWN)
    term.key(ENTER)
    term.wait('Run finished.')
    term.key(INTERRUPT)
    term.finish(1)
reports = list((base/'runs').rglob('project-run.json'))
assert len(reports) == 1
report = json.loads(reports[0].read_text())
assert report['result']['business']['committed'] == 2, report
assert report['cleanup']['status'] == 'complete', report
assert report['cleanup']['receipt']['agents'] == [], 'the live Board demo must not allocate an Agent'
print('Live Board showed counts 0, 1, 2 and committed row IDs during the Run, with complete cleanup and zero Agents')
