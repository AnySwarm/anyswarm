"""Drive a failed Harness change and recovery in a real Linux terminal."""
import os
from pathlib import Path
import sys
from anyswarm_terminal import Terminal, F5, F6, ENTER, INTERRUPT

cli = sys.argv[1]
base = Path(sys.argv[2])
env = {**os.environ, 'TERM': 'xterm-256color', 'XDG_CONFIG_HOME': str(base / 'config')}
for name in ('old', 'new'):
    (base / f'{name}.ts').write_text(f"""
import {{ writeFile }} from 'node:fs/promises';
export default {{ apiVersion: 1, id: '{name}-harness', async run(context) {{
  context.markRunning();
  await writeFile(new URL('./{name}-ran', import.meta.url), 'ran');
  return {{ outcome: 'completed', reason: 'done', artifacts: [], cleanup: {{ status: 'complete' }} }};
}} }};
""")

def choose(term, specifier):
    term.key(F6)
    term.wait('Configuration')
    term.menu(4)
    term.wait('AutoResearch')
    term.menu(10)
    term.wait('Harness module or package')
    term.paste(specifier)
    term.key(ENTER)

with Terminal([cli, '--harness', './old.ts', '--output-dir', str(base / 'runs')], base, env, rows=42, columns=120) as term:
    term.wait('Ready.')
    choose(term, './missing.ts')
    term.wait('Could not load Harness "./missing.ts"')
    term.key(F5)
    term.paste('must never run the previous Harness')
    term.key(ENTER)
    blocked = term.wait_any(('Select a working Harness in F6', 'Run finished.'))
    assert not (base / 'old-ran').exists(), 'The previous Harness ran after the switch failed'
    assert blocked == b'Select a working Harness in F6'
    choose(term, './new.ts')
    term.wait('Ready.')
    term.key(F5)
    term.paste('run only the selected Harness')
    term.key(ENTER)
    term.wait('Run finished.')
    term.key(INTERRUPT)
    term.finish(0)
assert (base / 'new-ran').exists()
assert not (base / 'old-ran').exists()
print('Failed Harness selection blocked launch, and a valid replacement ran')
