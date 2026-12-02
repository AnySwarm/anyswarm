"""The shared Personal observer disconnects from an independently live process."""
import os
from pathlib import Path
import sys
import time
from anyswarm_terminal import Terminal, F5, F8, ENTER, DOWN, INTERRUPT

cli, base, pid, heartbeat, disconnected, stopped, action = sys.argv[1:]
base = Path(base)
env = {**os.environ, 'TERM': 'xterm-256color', 'XDG_CONFIG_HOME': str(base/'configuration'),
       'TUI_BACKGROUND_PID': pid, 'TUI_DISCONNECTED': disconnected, 'TUI_STOPPED': stopped}
workspace = base / 'workspace'
workspace.mkdir()
with Terminal([cli, 'super', '--output-dir', str(base/'runs')], workspace, env) as term:
    term.wait('Ready.')
    term.key(F5)
    term.wait('Initial prompt')
    term.paste('Observe the independently running Personal fixture')
    term.key(ENTER)
    term.wait('BACKGROUND_OBSERVER_READY')
    if action == 'stop':
        term.key(F8)
        term.wait('Stop the whole Run?')
        term.key(DOWN)
        term.key(ENTER)
        term.wait('Run finished.')
        term.key(INTERRUPT)
        term.finish(0)
    else:
        term.key(b'q' if action == 'quit' else INTERRUPT)
        term.finish(0)
assert Path(disconnected).read_text() == 'disconnected'
if action == 'stop':
    assert Path(stopped).read_text() == 'stopped'
else:
    assert not Path(stopped).exists(), 'observer exit must not call the background stop operation'
    os.kill(int(pid), 0)
    previous = Path(heartbeat).read_text()
    limit = time.monotonic() + 2
    while Path(heartbeat).read_text() == previous and time.monotonic() < limit:
        time.sleep(0.02)
    assert Path(heartbeat).read_text() != previous, 'background process must keep doing work after observer exit'
print('Personal observer ' + action + ' restored the terminal and preserved explicit lifecycle ownership')
