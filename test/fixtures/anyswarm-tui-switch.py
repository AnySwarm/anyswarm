"""Drive failed selection and owned cleanup before switching in a real PTY."""
import json
import os
from pathlib import Path
import sys
from anyswarm_terminal import Terminal

cli, example_directory = sys.argv[1:]
base = Path(example_directory)
env = {**os.environ, 'TERM': 'xterm-256color', 'XDG_CONFIG_HOME': str(base / 'config')}
(base / 'old.ts').write_text("""
import { writeFile } from 'node:fs/promises';
export default { apiVersion: 1, id: 'old', async run(context) {
  await writeFile(new URL('./old-ran', import.meta.url), 'ran');
  return { outcome: 'completed', reason: 'done', artifacts: [], cleanup: { status: 'complete' } };
} };
""")
(base / 'owned.ts').write_text("""
import { writeFile } from 'node:fs/promises';
export default { apiVersion: 1, id: 'owned', async run(context) {
  context.markRunning();
  context.emit({kind:'owned', summary:'OWNED_RUNNING'});
  await new Promise(resolve => context.signal.addEventListener('abort', resolve, {once:true}));
  await new Promise(resolve => setTimeout(resolve, 50));
  await writeFile(new URL('./owned-clean', import.meta.url), 'clean');
  return { outcome: 'cancelled', reason: 'stopped', artifacts: [], cleanup: { status: 'complete' } };
} };
""")
(base / 'new.ts').write_text("""
import { readFile } from 'node:fs/promises';
export default { apiVersion: 1, id: 'new', async run(context) {
  await readFile(new URL('./owned-clean', import.meta.url));
  return { outcome: 'completed', reason: 'clean-switch', result: context.input.prompt, artifacts: [], cleanup: { status: 'complete' } };
} };
""")
with Terminal([cli, '-u', './missing.ts'], base, env, rows=24, columns=100) as term:
    term.wait('Could not load Harness "./missing.ts"')
    term.submit('/quit')
    term.finish(2)

with Terminal([cli, 'run', './old.ts', '--output-dir', str(base / 'runs')], base, env, rows=28, columns=100) as term:
    term.wait('ready. Enter a prompt')
    term.submit('/use ./missing.ts')
    term.wait('Could not load Harness "./missing.ts"')
    term.submit('must never run the previous Harness')
    term.wait('Select a working Harness with /use.')
    assert not (base / 'old-ran').exists()

    term.submit('/use ./owned.ts initial input')
    term.wait('OWNED_RUNNING')
    term.submit('/use ./new.ts task after cleanup')
    term.wait('/y to stop or /n to stay.')
    term.submit('/n')
    term.wait('Harness switch cancelled.')
    assert not (base / 'owned-clean').exists()
    term.submit('/use ./new.ts task after cleanup')
    term.wait('/y to stop or /n to stay.')
    term.submit('/y')
    term.wait('clean-switch')
    term.submit('/quit')
    term.finish(0)

reports = [json.loads(path.read_text()) for path in (base/'runs').rglob('project-run.json')]
assert len(reports) == 2
assert next(report for report in reports if report['harness']['id'] == 'new')['result'] == 'task after cleanup'
assert (base / 'owned-clean').exists()
assert not (base / 'old-ran').exists()
print('Failed selection fenced launch and confirmed foreground switching waited for cleanup')
