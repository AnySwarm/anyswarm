"""Private Linux subreaper for one trusted activation. fd 3 belongs only to the host."""
import ctypes
import json
import os
import select
import signal
import sqlite3
import subprocess
import sys
import time

DB, RESOURCE, SESSION, WRITER, GRACE = sys.argv[1:6]
CONTROL = 3


def children():
    # Some kernels omit /proc/<pid>/task/<tid>/children. Read PPid from stat
    # after the last ')' because the process name itself can contain ')' or spaces.
    for name in os.listdir('/proc'):
        if not name.isdigit():
            continue
        try:
            with open('/proc/' + name + '/stat', 'rb') as source:
                if int(source.read().rsplit(b')', 1)[1].split()[1]) == os.getpid():
                    yield int(name)
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            continue


def terminate(sig):
    # A direct child cannot lose its PID until our only thread reaps it.
    # Descendants that create sessions are adopted here when their parents die.
    for pid in children():
        try:
            descriptor = os.pidfd_open(pid)
            try:
                # Verify kernel childcare against the open handle. A procfs
                # namespace mismatch or a stale listing must never widen scope.
                if os.waitid(os.P_PIDFD, descriptor, os.WEXITED | os.WNOHANG | os.WNOWAIT) is None:
                    signal.pidfd_send_signal(descriptor, sig)
            finally:
                os.close(descriptor)
        except (ChildProcessError, ProcessLookupError):
            pass


def run():
    # PR_SET_CHILD_SUBREAPER. Never execute user code without this boundary.
    if ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) != 0:
        raise OSError('subreaper unavailable')
    os.close(os.pidfd_open(os.getpid()))
    if not hasattr(signal, 'pidfd_send_signal') or not hasattr(os, 'P_PIDFD'):
        raise OSError('pidfd signaling unavailable')
    packet = bytearray()
    while b'\n' not in packet:
        data = os.read(CONTROL, 4096)
        if not data or len(packet) + len(data) > 65536:
            return 1
        packet.extend(data)
    if not packet.endswith(b'\n') or select.select([CONTROL], [], [], 0)[0]:
        return 1
    launch = json.loads(packet)
    with sqlite3.connect(DB) as conn:
        row = conn.execute('SELECT session, writer FROM leases WHERE resource=?', (RESOURCE,)).fetchone()
        if row != (SESSION, WRITER):
            return 1
    task = subprocess.Popen(launch['args'], env=launch['env'], start_new_session=True, close_fds=True)
    cancelled = False
    closing = None
    while True:
        while True:
            try:
                pid, status = os.waitpid(-1, os.WNOHANG)
            except ChildProcessError:
                # ECHILD covers the target AND adopted descendants, even in other process groups.
                return 0 if task.returncode == 0 and not cancelled else 1
            if pid == 0:
                break
            if pid == task.pid:
                task.returncode = os.waitstatus_to_exitcode(status)
        if closing is None:
            if task.returncode is None:
                if not select.select([CONTROL], [], [], 0.01)[0]:
                    continue
                cancelled = True  # control byte or EOF from the dying host
            closing = time.monotonic()
        hard = (time.monotonic() - closing) * 1000 >= int(GRACE)
        terminate(signal.SIGKILL if hard else signal.SIGTERM)
        time.sleep(0.01)


def main():
    try:
        status = run()
    except Exception:
        # Setup can fail before the first launch. If any child may remain,
        # keep the reservation instead of claiming a completed cleanup.
        try:
            os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            status = 1
        else:
            return 1
    with sqlite3.connect(DB) as conn:
        changed = conn.execute('UPDATE leases SET writer=NULL WHERE resource=? AND session=? AND writer=?',
                               (RESOURCE, SESSION, WRITER)).rowcount
    return status if changed == 1 else 1


if __name__ == '__main__':
    sys.exit(main())
