"""Standalone Darwin counterexample. Only signal an unreaped child group of this probe."""
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time


def wait_for(predicate):
    deadline = time.monotonic() + 5
    while not predicate():
        if time.monotonic() >= deadline:
            raise TimeoutError("probe stalled")
        time.sleep(0.02)


def main():
    command = [sys.executable, "-I", str(Path(__file__).resolve())]
    if len(sys.argv) == 1:
        with tempfile.TemporaryDirectory() as root:
            subprocess.run(command + ["driver"], cwd=root, check=True, timeout=25)
        return
    role = sys.argv[1]
    heartbeat = Path("heartbeat")
    finish = Path("finish")
    deadline = time.monotonic() + 15
    if role == "driver":
        try:
            subprocess.run(command + ["launcher"], check=True, timeout=3)
            wait_for(heartbeat.exists)
            size = heartbeat.stat().st_size
            wait_for(lambda: heartbeat.stat().st_size > size)
            print("Heartbeat advanced after launcher exit", flush=True)
            for request in ["append", "stop"]:
                subprocess.run(command + [request], check=True, timeout=3)
            size = heartbeat.stat().st_size
            wait_for(lambda: heartbeat.stat().st_size > size)
            print("Writer still active after group termination and ECHILD")
        finally:
            finish.touch()
            if heartbeat.exists():
                wait_for(Path("done").exists)
    elif role == "launcher":
        subprocess.Popen(command + ["owner"], start_new_session=True,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL)
    elif role == "owner":
        task = subprocess.Popen(command + ["task"], start_new_session=True)
        wait_for(Path("stop").exists)
        if task.poll() is not None:
            raise RuntimeError("lost group leader")
        os.killpg(task.pid, signal.SIGTERM)
        if task.wait(timeout=2) != -signal.SIGTERM:
            raise RuntimeError("unexpected exit")
        try:
            os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            Path("pending").touch()
    elif role == "task":
        subprocess.Popen(command + ["writer"], start_new_session=True)
        while time.monotonic() < deadline and not finish.exists():
            time.sleep(0.02)
    elif role == "writer":
        with heartbeat.open("ab", buffering=0) as stream:
            while time.monotonic() < deadline and not finish.exists():
                stream.write(b".")
                if Path("append").exists() and not Path("result").exists():
                    Path("result").write_text(Path("append").read_text())
                time.sleep(0.03)
        Path("done").touch()
    elif role == "append":
        Path("append.tmp").write_text("second instruction")
        Path("append.tmp").rename("append")
        result = Path("result")
        wait_for(lambda: result.exists() and result.read_text() == "second instruction")
        print("Independent client confirmed follow-up")
    elif role == "stop":
        Path("stop").touch()
        wait_for(Path("pending").exists)


if __name__ == "__main__":
    if sys.platform != "darwin":
        raise SystemExit("Run on Darwin")
    main()
