"""The shared Personal observer disconnects from an independently live process."""
import os
from pathlib import Path
import sys
import time
from anyswarm_terminal import Terminal

cli, base, pid, heartbeat, disconnected, stopped, action = sys.argv[1:]
base = Path(base)
env = {**os.environ, 'TERM': 'xterm-256color', 'XDG_CONFIG_HOME': str(base/'configuration'),
       'TUI_BACKGROUND_PID': pid, 'TUI_DISCONNECTED': disconnected, 'TUI_STOPPED': stopped}
workspace = base / 'workspace'
workspace.mkdir(exist_ok=True)
(workspace / 'foreground.ts').write_text("""
export default { apiVersion: 1, id: 'foreground', async run(context) {
  context.emit({kind:'foreground', summary:'FOREGROUND_AFTER_DETACH'});
  return {outcome:'completed',reason:'done',artifacts:[],cleanup:{status:'complete'}};
} };
""")
(workspace / 'foreground-hold.ts').write_text("""
import { writeFile } from 'node:fs/promises';
export default { apiVersion: 1, id: 'foreground-hold', async run(context) {
  context.markRunning();
  context.emit({kind:'foreground', summary:'FOREGROUND_BEFORE_ATTACH'});
  await new Promise(resolve => context.signal.addEventListener('abort', resolve, {once:true}));
  await writeFile(new URL('./foreground-clean', import.meta.url), 'clean');
  return {outcome:'cancelled',reason:'switched',artifacts:[],cleanup:{status:'complete'}};
} };
""")
with Terminal([cli, '--output-dir', str(base/'runs')], workspace, env, rows=26, columns=100) as term:
    term.wait('Choose a Harness with /use')
    if action == 'switch':
        term.submit('/use ./foreground-hold.ts first task')
        term.wait('FOREGROUND_BEFORE_ATTACH')
        term.submit('/super')
        term.wait('/y to stop or /n to stay.')
        term.submit('/y')
    elif action == 'quit':
        term.key(b'\x1b[D')
        term.wait('super · Background · running')
        term.key(b'\r')
        term.wait('a Attach')
        term.key('a')
    else:
        term.submit('/super')
    term.wait('BACKGROUND_OBSERVER_READY')
    if b'Attached to background Session.' not in term.output:
        term.wait('Attached to background Session.')
    if action == 'stop':
        term.submit('/stop')
        term.wait('Cleanup complete')
        if b'Run stop accepted' not in term.output:
            term.wait('Run stop accepted')
        term.submit('/quit')
        term.finish(0)
        with Terminal([cli], workspace, env, rows=26, columns=100) as history:
            history.wait('Choose a Harness with /use')
            history.key(b'\x1b[D')
            history.wait('super · Background · stopped')
    elif action == 'switch':
        assert (workspace / 'foreground-clean').read_text() == 'clean'
        term.submit('/use ./foreground.ts next task')
        term.wait('FOREGROUND_AFTER_DETACH')
        term.submit('/quit')
        term.finish(0)
    else:
        term.submit('q')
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
