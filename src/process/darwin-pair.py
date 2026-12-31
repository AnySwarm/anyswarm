"""Darwin Codex and bounded project tools, independently witnessed."""
import json
import os
from pathlib import Path
import re
import resource
import select
import signal
import sqlite3
import stat
import subprocess
import sys
import time

DB, KEY, SESSION, WRITER, BINARY, *EXTRA = sys.argv[1:]
HOME = Path(os.environ['HOME'])


def limit():
    resource.setrlimit(resource.RLIMIT_NPROC, (0, 0))
    if resource.getrlimit(resource.RLIMIT_NPROC) != (0, 0):
        raise RuntimeError('process limit unavailable')


def marker(suffix):
    return HOME / (WRITER + '.' + suffix)


def register(fd, role):
    # One atomic message on a private inherited pipe. No writer acts before ACK.
    pid = os.getpid()
    nonce = os.urandom(16).hex()
    frame = f'{pid} {role} {os.getpgrp()} {nonce}\n'.encode()
    if os.write(fd, frame) != len(frame):
        raise RuntimeError('incomplete registration')
    end = time.monotonic() + 3
    while not marker('ack-' + nonce).exists():
        if time.monotonic() >= end:
            raise TimeoutError('registration')
        time.sleep(0.005)


def observe(fd, supervisor, owner):
    queue = select.kqueue()
    active = set()
    roster = {}

    def watch(pid, role, group):
        if pid <= 1 or str(pid) in roster:
            raise RuntimeError('ambiguous identity')
        queue.control([select.kevent(pid, filter=select.KQ_FILTER_PROC,
                                    flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT,
                                    fflags=select.KQ_NOTE_EXIT)], 0, 0)
        roster[str(pid)] = [role, group]
        active.add(pid)

    watch(supervisor, 'supervisor', None)
    watch(owner, 'owner', None)
    if os.getppid() != supervisor:
        raise RuntimeError('supervisor lost before registration')
    marker('ready').write_text(str(os.getpid()))
    end = time.monotonic() + 86500
    sealed = False
    buf = b''

    def collect():
        if time.monotonic() >= end:
            raise TimeoutError('incomplete evidence')
        for event in queue.control([], 32, 0.01):
            if event.flags & select.KQ_EV_ERROR or not event.fflags & select.KQ_NOTE_EXIT:
                raise RuntimeError('unverified exit')
            active.remove(event.ident)
            marker('gone-' + str(event.ident)).touch()

    while not sealed or active - {owner}:
        if not sealed and select.select([fd], [], [], 0)[0]:
            chunk = os.read(fd, 4096)
            if not chunk:
                if buf:
                    raise RuntimeError('partial registration')
                sealed = True
                marker('registered-tmp').write_text(json.dumps(roster))
                marker('registered-tmp').rename(marker('registered'))
            buf += chunk
            while b'\n' in buf:
                line, buf = buf.split(b'\n', 1)
                pid, role, group, nonce = line.decode().split()
                if len(nonce) != 32 or not all(c in '0123456789abcdef' for c in nonce):
                    raise RuntimeError('invalid registration')
                if role not in ('tool', 'codex') or len(roster) >= 16:
                    raise RuntimeError('unsupported role')
                watch(int(pid), role, int(group))
                marker('ack-' + nonce).touch(exist_ok=False)
        collect()
    # EOF seals all launch capabilities. Each ACK was issued after NOTE_EXIT
    # registration. A lost observer cannot produce this conditional commit.
    if not {'tool', 'codex'} <= {r[0] for r in roster.values()}:
        raise RuntimeError('missing role evidence')
    proof = json.dumps(roster)
    with sqlite3.connect(DB) as db:
        db.execute('CREATE TABLE IF NOT EXISTS pair_exit(resource, session PRIMARY KEY, writer, owner, roster, owner_dead)')
        updated = db.execute("UPDATE leases SET writer=NULL WHERE resource=? AND session=? AND writer=? AND state='active'",
                             (KEY, SESSION, WRITER))
        if updated.rowcount != 1:
            raise RuntimeError('writer mismatch')
        db.execute('INSERT INTO pair_exit VALUES(?,?,?,?,?,?)', (KEY, SESSION, WRITER, owner, proof, int(owner not in active)))
    marker('exited').write_text(proof)
    while owner in active:
        with sqlite3.connect(DB) as db:
            if not db.execute('SELECT 1 FROM leases WHERE resource=? AND session=?', (KEY, SESSION)).fetchone():
                return
        collect()
    with sqlite3.connect(DB) as db:
        db.execute('UPDATE pair_exit SET owner_dead=1 WHERE session=? AND writer=?', (SESSION, WRITER))


def checked_file(path):
    info = os.stat(path, follow_symlinks=False)
    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.getuid()
            or info.st_size > 65536 or info.st_mode & 0o7111):
        raise ValueError('unsafe file')
    return info


def operation(request, writable):
    name, args = request['name'], request['args']
    path = args['path']
    # One component relative to the inherited project cwd. No parent symlink walk.
    if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}', path):
        raise ValueError('invalid path')
    if re.fullmatch(r'(credentials|secrets?)(\..*)?|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx)', path, re.I):
        raise ValueError('private file')
    if name not in ('project_read', 'project_write', 'project_check'):
        raise ValueError('unknown operation')
    if set(args) != ({'path'} if name == 'project_read' else {'path', 'text'}):
        raise ValueError('unexpected arguments')
    text = args.get('text', '')
    if not isinstance(text, str) or '\0' in text or len(text.encode()) > 65536:
        raise ValueError('invalid text')
    if name != 'project_write':
        info = checked_file(path)
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, 'rb') as f:
            if not os.path.samestat(info, os.fstat(fd)):
                raise ValueError('replaced file')
            data = f.read(65537)
            if len(data) != info.st_size or b'\0' in data or not os.path.samestat(info, checked_file(path)):
                raise ValueError('invalid file')
        value = data.decode('utf-8')
        return {'text': value} if name == 'project_read' else {'passed': value == text}
    if not writable:
        raise ValueError('read only')
    try:
        prior = checked_file(path)
        if not prior.st_mode & stat.S_IWUSR:
            raise ValueError('not writable')
        operation({'name': 'project_read', 'args': {'path': path}}, False)
    except FileNotFoundError:
        prior = None
    temporary = '.anyswarm-' + os.urandom(16).hex()
    fd = os.open(temporary, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(text.encode())
            f.flush()
            if not os.path.samestat(os.fstat(fd), checked_file(temporary)):
                raise ValueError('staging file changed')
        if prior is None:
            os.link(temporary, path, follow_symlinks=False)
        else:
            current = checked_file(path)
            if not os.path.samestat(prior, current) or prior.st_ctime_ns != current.st_ctime_ns:
                raise ValueError('concurrent edit')
            os.replace(temporary, path)
    finally:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass
    return {'written': True}


def tool():
    fd = int(EXTRA[0])
    register(fd, 'tool')
    os.close(fd)
    launch = json.loads(marker('launch').read_text())
    writable = launch['writable'] is True
    cwd = os.stat('.')
    if launch['identity'].split('/')[:2] != [str(cwd.st_dev), str(cwd.st_ino)]:
        raise RuntimeError('project changed')
    seq = 1
    while not select.select([0], [], [], 0.02)[0]:
        src = marker(str(seq) + '.request')
        if not src.exists():
            continue
        try:
            value = operation(json.loads(src.read_bytes()), writable)
            result = {'ok': True, 'value': value}
        except (OSError, ValueError, TypeError, KeyError):
            result = {'ok': False}
        src.unlink()
        tmp = marker(str(seq) + '.reply')
        tmp.write_text(json.dumps(result))
        tmp.rename(marker(str(seq) + '.result'))
        seq += 1


def exited(child):
    if child.returncode is None:
        pid, status = os.waitpid(child.pid, os.WNOHANG)
        if pid == child.pid:
            child.returncode = os.waitstatus_to_exitcode(status)
    return child.returncode is not None


def reap(child):
    # One waiter. Never signal a cached PID or a group. ECHILD raises and
    # leaves the lease pending, even if the child appears to have disappeared.
    deadline = time.monotonic() + 0.35
    while not exited(child):
        if time.monotonic() >= deadline:
            try:
                os.kill(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            pid, status = os.waitpid(child.pid, 0)
            if pid != child.pid:
                raise RuntimeError('missing exit proof')
            child.returncode = os.waitstatus_to_exitcode(status)
            break
        time.sleep(0.01)


def supervise():
    signal.signal(signal.SIGCHLD, signal.SIG_DFL)
    with sqlite3.connect(DB) as db:
        row = db.execute("SELECT session,writer FROM leases WHERE resource=? AND state='active'", (KEY,)).fetchone()
        if row != (SESSION, WRITER):
            raise RuntimeError('lost lease')
    with (HOME / (WRITER + '.roles')).open('x') as roster:
        json.dump(['project-tools', 'app-server'], roster)
    read_fd, write_fd = os.pipe()
    observer = subprocess.Popen([sys.executable, '-I', '-B', __file__, DB, KEY, SESSION, WRITER,
                                 'observe', str(read_fd), str(os.getpid()), str(os.getppid())],
                                pass_fds=(read_fd,), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, start_new_session=True)
    os.close(read_fd)
    end = time.monotonic() + 3
    while not marker('ready').exists():
        if observer.poll() is not None or time.monotonic() >= end:
            raise RuntimeError('no observer')
        time.sleep(0.01)
    children = []
    try:
        for role in ('tool', 'codex'):
            children.append(subprocess.Popen(
                [sys.executable, '-I', '-B', __file__, DB, KEY, SESSION, WRITER, role, str(write_fd), BINARY],
                stdin=subprocess.PIPE, stdout=subprocess.DEVNULL if role == 'tool' else None,
                start_new_session=True, pass_fds=(write_fd,), preexec_fn=limit))
        os.close(write_fd)
        if any(os.getpgid(c.pid) != c.pid for c in children):
            raise RuntimeError('expected independent sessions')
        server = children[1]
        (HOME / (WRITER + '.active')).write_text(json.dumps([c.pid for c in children]))
        os.set_blocking(server.stdin.fileno(), False)
        buf = bytearray()
        deadline = time.monotonic() + 86400
        while time.monotonic() < deadline and not any(exited(c) for c in children) and observer.poll() is None:
            readable, writable, _ = select.select([0], [server.stdin] if buf else [], [], 0.02)
            if readable:
                data = os.read(0, 65536)
                if not data:
                    break
                buf.extend(data)
                if len(buf) > 1048576:
                    raise RuntimeError('frame overflow')
            if writable:
                del buf[:os.write(server.stdin.fileno(), buf)]
    finally:
        for child in children:
            child.stdin.close()
        for child in children:
            reap(child)


if sys.platform != 'darwin' or not os.getuid() or os.getuid() != os.geteuid():
    sys.exit(1)
if BINARY == 'tool':
    tool()
elif BINARY == 'observe':
    observe(*map(int, EXTRA))
elif BINARY == 'codex':
    register(int(EXTRA[0]), 'codex')
    os.close(int(EXTRA[0]))
    launch = json.loads(marker('launch').read_text())
    os.chdir(HOME)
    os.environ['CODEX_HOME'] = launch['account']
    os.execv(EXTRA[1], [EXTRA[1], *launch['args']])
else:
    supervise()
