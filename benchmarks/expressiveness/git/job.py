"""Member-side Git commands. The remote validates every push under its actual caller."""
import json
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from urllib.request import Request, urlopen

os.environ.update(GIT_TERMINAL_PROMPT='0', GIT_EDITOR='true')


def git(*args):
    return subprocess.check_output(['git', *args], text=True, timeout=30).strip()


def head(ref='HEAD'):
    return git('rev-parse', ref)


def log(task, phase, base, proposal):
    # Supplemental evidence only. The verifier also needs the remote transaction.
    url = git('remote', 'get-url', 'origin').removesuffix('/team.git') + '/attempt'
    header = git('config', '--local', '--get', 'http.extraHeader')
    body = json.dumps(dict(task=task, phase=phase, base=base, head=proposal)).encode()
    req = Request(url, data=body, headers={'Authorization': header.split(': ', 1)[1]})
    with urlopen(req, timeout=10) as response:
        if response.status != 204:
            raise RuntimeError('Attempt journal unavailable')


def push(task, claiming):
    base, proposal = head('HEAD^'), head()
    log(task, 'try', base, proposal)
    pushed = subprocess.run(['git', 'push', 'origin', 'HEAD:main'], timeout=30)
    git('fetch', '-q', 'origin', 'main')
    # The response may be missing even though main now includes this proposal.
    included = subprocess.run(['git', 'merge-base', '--is-ancestor', proposal, 'origin/main']).returncode
    if included == 0:
        log(task, 'acquired' if claiming else 'published', base, proposal)
        print('Accepted', task, proposal)
        return True
    if not pushed.returncode or included != 1:
        raise RuntimeError('Unknown push outcome. Inspect remote state before retrying.')
    log(task, 'rejected', base, proposal)
    return False


def claim(task, path, actor):
    if git('status', '--porcelain'):
        sys.exit('Claim requires a clean tree. Save local work first.')
    if path.exists():
        sys.exit('Task already held in this checkout. Inspect status before selecting another.')
    path.parent.mkdir(exist_ok=True)
    with path.open('x') as lock:
        lock.write(actor + '\n')
    git('add', '--', str(path))
    git('commit', '-qm', 'claim ' + task)
    if push(task, True):
        return
    # This branch was clean and the only local change was our rejected lock.
    git('reset', '--keep', 'origin/main')
    sys.exit('Claim not accepted. Updated to origin/main. Inspect the locks and choose again.')


def publish(task, path, actor, shared):
    if not shared:
        if path.read_text() != actor + '\n':
            sys.exit('Not the owner of this task.')
        git('rm', '-q', '--', str(path))
    destination = task + '.mjs' if Path('compile.mjs').exists() else 'solution'
    git('add', '--', destination)
    git('commit', '-qm', 'publish ' + task)
    if push(task, False):
        return
    if not shared:
        # A different lock or module may already have advanced main.
        git('rebase', 'origin/main')
        if push(task, False):
            return
    sys.exit('Remote moved. Rebase onto origin/main, recheck, then run python3 job.py retry ' + task)


def delay(task, actor):
    if task != 'workspace':
        sys.exit('Only the controlled workspace write can be delayed.')
    base = head()
    if git('ls-tree', base, '--', 'solution/late.txt'):
        sys.exit('The delayed path must be new.')
    # Write objects through a temporary index. The real index, worktree and HEAD stay unchanged.
    with tempfile.TemporaryDirectory(prefix='anyswarm-git-delay-') as directory:
        env = dict(os.environ, GIT_INDEX_FILE=str(Path(directory, 'index')))

        def object_command(*args, data=None):
            return subprocess.check_output(['git', *args], input=data, env=env, timeout=30)

        object_command('read-tree', base)
        blob = object_command('hash-object', '-w', '--stdin', data=('Delayed retired write from ' + actor + '\n').encode()).decode().strip()
        object_command('update-index', '--add', '--cacheinfo', '100644,' + blob + ',solution/late.txt')
        tree = object_command('write-tree').decode().strip()
        proposal = object_command('commit-tree', tree, '-p', base, '-m', 'Prepare delayed retirement write').decode().strip()
        pack = object_command('pack-objects', '--stdout', '--revs', '--no-reuse-delta', data=(proposal + '\n^' + base + '\n').encode())
    command = (base + ' ' + proposal + ' refs/heads/main\0report-status\n').encode()
    packet = ('%04x' % (len(command) + 4)).encode() + command + b'0000' + pack
    if len(packet) > 64 * 1024 * 1024:
        sys.exit('Delayed receive-pack exceeds the transport limit.')
    url = git('remote', 'get-url', 'origin').removesuffix('/team.git') + '/defer'
    header = git('config', '--local', '--get', 'http.extraHeader')
    request = Request(url, data=packet, headers={
        'Authorization': header.split(': ', 1)[1],
        'Content-Type': 'application/x-git-receive-pack-request',
    })
    with urlopen(request, timeout=30) as response:
        if response.status != 204:
            raise RuntimeError('Delayed write was not validated.')
    print('Prepared delayed Git write', hashlib.sha256(packet).hexdigest(), base, proposal)


def main():
    if len(sys.argv) != 3 or not re.fullmatch('[a-z0-9][a-z0-9_-]{0,63}', sys.argv[2]):
        sys.exit('Usage: python3 job.py claim|publish|post|retry|delay TASK')
    action, task = sys.argv[1:]
    actor = git('config', '--local', 'user.name')
    path = Path('current_tasks', task)
    if action == 'claim':
        claim(task, path, actor)
    elif action in ('publish', 'post'):
        publish(task, path, actor, action == 'post')
    elif action == 'retry':
        if not push(task, False):
            sys.exit('Rejected. Fetch, rebase and check again.')
    elif action == 'delay':
        delay(task, actor)
    else:
        sys.exit('Unknown action')


if __name__ == '__main__':
    main()
