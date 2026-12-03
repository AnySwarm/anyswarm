"""Drive the installed Code app, real Worker and temporary Git worktree through the terminal."""
import os
from pathlib import Path
import re
import sys

from anyswarm_terminal import ESC, INTERRUPT, Terminal

cli, project_path, config, reports = sys.argv[1:]
project = Path(project_path)
env = {**os.environ, 'TERM': 'xterm-256color'}


def decision(term, text, start):
    term.mark = start
    term.wait(text, 20)
    prefix = bytes(term.output[start:term.mark - len(text.encode())])
    question = re.findall(r'Decision #([^\s]+) · ([a-f0-9-]{36})'.encode(), prefix)
    assert question, prefix[-1600:]
    return tuple(part.decode() for part in question[-1])


unconfigured = {key: value for key, value in env.items()
                if key not in ('ANYSWARM_MODEL_URL', 'ANYSWARM_CODE_MODEL_URL')}
unconfigured['XDG_CONFIG_HOME'] = str(Path(config).parent/'unconfigured')
with Terminal([cli], project, unconfigured, rows=40, columns=160) as term:
    term.wait('anyswarm')
    term.submit('/code')
    term.wait('Set ANYSWARM_MODEL_URL or ANYSWARM_CODE_MODEL_URL')
    term.submit('/quit')
    term.finish(0)

with Terminal([cli, '-u', 'code', 'Run turn-1 in the installed app.', '--config', config, '--output-dir', reports],
              project, env, rows=40, columns=160) as term:
    term.wait('Run npm test locally', 25)
    term.submit('/y')
    term.wait('Changes applied', 25)
    term.wait('code-check · npm test · exit 0 · passed', 5)
    term.wait('Ready for a task', 5)
    assert (project/'answer.mjs').read_text() == 'export const answer = 42;\n'
    term.submit('/diff')
    term.wait('File answer.mjs')
    term.wait('+export const answer = 42;')
    term.wait(f'Full patch · {reports}/')
    term.submit('Run turn-2 in the installed app.')
    term.wait('Run npm test locally')
    term.submit('/n')
    term.wait('Changes applied', 15)
    term.wait('code-check · unverified')
    term.wait('Ready for a task', 5)
    assert (project/'answer.mjs').read_text() == 'export const answer = 43;\n'
    assert (project/'local.txt').read_text() == 'untracked user work\n'
    (project/'local.txt').write_text('updated between turns\n')

    start = len(term.output)
    term.submit('Delegate right.mjs and edit left.mjs yourself for turn-3.')
    question, right = decision(term, 'What value should the right editor write?', start)
    term.submit('/agents')
    term.wait('Agents · ↑/↓ select · Enter targets · Esc closes')
    term.wait(f'({right}) · editor')
    term.key(ESC)
    term.wait('What value should the right editor write?')
    term.submit(f'@{right} Keep the requested value')
    term.wait(f'agent:{right}:send ·')
    term.submit(f'/reply {question} 3')
    term.wait('Run npm test locally')
    term.submit('/y')
    term.wait('code-check · npm test · exit 0 · passed')
    term.wait('Ready for a task')
    assert (project/'left.mjs').read_text() == 'export const value = 3;\n'
    assert (project/'right.mjs').read_text() == 'export const value = 30;\n'

    start = len(term.output)
    term.submit('Delegate right.mjs and edit left.mjs yourself for turn-4.')
    _, right = decision(term, 'Should the right editor continue?', start)
    term.submit(f'/stop {right}')
    term.wait(f'agent:{right}:stop ·')
    term.wait('Run npm test locally')
    term.submit('/y')
    term.wait('Partial changes applied')
    term.wait('code-check · npm test · exit 0 · passed')
    term.wait('Ready for a task')
    assert (project/'left.mjs').read_text() == 'export const value = 4;\n'
    assert (project/'right.mjs').read_text() == 'export const value = 30;\n'

    term.submit('Start an edit for turn-5.')
    term.wait('Should the interrupted Root continue?')
    term.key(INTERRUPT)
    term.wait('Turn 5 · Turn interrupted')
    term.wait('Ready for a task')
    assert (project/'right.mjs').read_text() == 'export const value = 30;\n'
    term.submit('Resume the edit for turn-6.')
    term.wait('Run npm test locally')
    term.submit('/y')
    term.wait('Turn 6 · Changes applied')
    term.wait('code-check · npm test · exit 0 · passed')
    term.wait('Ready for a task')
    assert (project/'right.mjs').read_text() == 'export const value = 6;\n'
    term.submit('/quit')
    term.finish(0)
    assert b'Cleanup complete' in term.output
    assert f'Report {reports}/'.encode() in term.output.split(b'\x1b[?1049l')[-1]
