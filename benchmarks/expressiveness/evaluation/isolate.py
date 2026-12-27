"""Execute candidate build and checks only inside owned, bounded containers."""
from __future__ import annotations

import base64
import json
import subprocess
import time
import uuid
from pathlib import Path

from catalog import TASKS, sha256

HARNESS = r'''
import base64, hashlib, json, os, selectors, signal, subprocess, sys, time
packet=json.load(sys.stdin)
root='/tmp/anyswarm-check'
os.makedirs(root+'/src/deep',exist_ok=True)
for name in ['root.txt','src/alpha.py','src/deep/extra.py']:
    with open(root+'/'+name,'w') as stream:stream.write('fixture\n')
os.chdir(root)
if packet.get('hash'):
    with open(packet['binary'],'rb') as stream:
        checksum=hashlib.sha256()
        for part in iter(lambda:stream.read(65536),b''):checksum.update(part)
        print(json.dumps({'sha256':checksum.hexdigest()}))
    sys.exit(0)
data=base64.b64decode(packet.get('stdinBase64',''))
child=subprocess.Popen([packet['binary'],*packet['argv']],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
selector=selectors.DefaultSelector()
pending=memoryview(data)
if pending:selector.register(child.stdin,selectors.EVENT_WRITE,'stdin')
else:child.stdin.close()
selector.register(child.stdout,selectors.EVENT_READ,'stdout')
selector.register(child.stderr,selectors.EVENT_READ,'stderr')
out={'stdout':bytearray(),'stderr':bytearray()};limit=65536;deadline=time.monotonic()+packet.get('timeout',5)
timeout=False;truncated=False
while selector.get_map():
    if time.monotonic()>deadline:
        timeout=True
        try:os.killpg(child.pid,signal.SIGKILL)
        except ProcessLookupError:pass
        break
    for key,_ in selector.select(.05):
        if key.data=='stdin':
            try:pending=pending[os.write(key.fd,pending[:4096]):]
            except BrokenPipeError:pending=memoryview(b'')
            if not pending:selector.unregister(key.fileobj);child.stdin.close()
            continue
        chunk=os.read(key.fd,4096)
        if not chunk:selector.unregister(key.fileobj);continue
        out[key.data].extend(chunk)
        if len(out[key.data])>limit:
            truncated=True
            try:os.killpg(child.pid,signal.SIGKILL)
            except ProcessLookupError:pass
            break
    if truncated:break
try:child.wait(timeout=1)
except subprocess.TimeoutExpired:
    try:os.killpg(child.pid,signal.SIGKILL)
    except ProcessLookupError:pass
    child.wait()
print(json.dumps({'exit':child.returncode,'timeout':timeout,'truncated':truncated,
 'stdoutBase64':base64.b64encode(out['stdout'][:limit]).decode(),
 'stderrBase64':base64.b64encode(out['stderr'][:limit]).decode()}))
'''


def docker(args: list[str], *, data: bytes | None = None, timeout: int = 60, check: bool = True) -> subprocess.CompletedProcess:
    result = subprocess.run(["docker", *args], input=data, capture_output=True, timeout=timeout)
    if check and result.returncode:
        raise RuntimeError("Docker operation failed: " + result.stderr.decode(errors="replace")[:1000])
    return result



def image_exists(name: str) -> bool:
    observed = docker(["image", "inspect", name], check=False)
    if observed.returncode == 0: return True
    if b'No such image:' in observed.stderr or b'No such object:' in observed.stderr: return False
    raise RuntimeError("Cannot verify evaluation image removal")


def restrictions(label: str, *, readonly: bool = False) -> list[str]:
    args = ["--pull=never", "--network=none", "--cpus=2", "--memory=4g", "--pids-limit=512",
            "--cap-drop=ALL", "--security-opt=no-new-privileges", "--label", "anyswarm.evaluation=" + label,
            "--user=1000:1000"]
    if readonly: args += ["--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev,size=64m"]
    return args


def execute(image: str, binary: str, argv: list[str], stdin: str = "", *, label: str) -> dict:
    if len(argv) > 64 or any(not isinstance(x, str) or "\0" in x or len(x) > 8192 for x in argv):
        raise ValueError("Provide at most 64 ordinary argument strings")
    if len(stdin.encode()) > 65536: raise ValueError("Probe input exceeds 64 KiB")
    packet = {"binary": binary, "argv": argv, "stdinBase64": base64.b64encode(stdin.encode()).decode()}
    command = ["run", "--rm", "-i", *restrictions(label, readonly=True), "--entrypoint=/usr/bin/python3", image,
               "-I", "-c", HARNESS]
    result = docker(command, data=json.dumps(packet).encode(), timeout=20)
    return json.loads(result.stdout)


def normalize(value: bytes, mode: str | None) -> bytes:
    if mode == "paths":
        # fd's output order is unspecified and its equivalent leading './'
        # spelling differs between invocation forms.
        lines = [line.removeprefix(b"./") for line in value.splitlines()]
        return b"\n".join(sorted(lines)) + (b"\n" if lines else b"")
    return value


def check_case(observation: dict, case: dict) -> bool:
    if observation.get("timeout") or observation.get("truncated"): return False
    stdout = base64.b64decode(observation["stdoutBase64"])
    stderr = base64.b64decode(observation["stderrBase64"])
    if case.get("reject"):
        return observation.get("exit") is not None and observation["exit"] > 0 and bool(stderr.strip()) and not stdout.strip()
    return observation.get("exit") == case["exit"] and normalize(stdout, case.get("normalize")) == case["stdout"].encode()


class BuiltCandidate:
    """A build snapshot with no surviving build processes and a read-only runner."""
    def __init__(self, task: str, archive: Path, output: Path, label: str):
        self.task, self.archive, self.output, self.label = task, archive, output, label
        self.container = "anyswarm-build-" + uuid.uuid4().hex[:16]
        self.image = "anyswarm-check-candidate:" + uuid.uuid4().hex[:16]
        self.report: dict = {"built": False}
        self.created = False
        self.committed = False

    def __enter__(self):
        started = time.monotonic()
        try:
            docker(["run", "-d", "--name", self.container, *restrictions(self.label), "--entrypoint=/bin/sh",
                    TASKS[self.task]["digest"], "-c", "sleep 1800"])
            self.created = True
            wipe = "find /workspace -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +"
            docker(["exec", self.container, "/bin/sh", "-c", wipe])
            docker(["exec", "-i", self.container, "tar", "-xzf", "-", "-C", "/workspace"], data=self.archive.read_bytes())
            seed = "git -c init.defaultBranch=gold init -q && git -c user.email=gold@local -c user.name=gold -c commit.gpgsign=false add -A && GIT_AUTHOR_DATE='2000-01-01T00:00:00Z' GIT_COMMITTER_DATE='2000-01-01T00:00:00Z' git -c user.email=gold@local -c user.name=gold -c commit.gpgsign=false commit -q --allow-empty -m gold"
            docker(["exec", "--workdir=/workspace", self.container, "/bin/sh", "-c", seed])
            result = docker(["exec", "--workdir=/workspace", self.container, "/bin/sh", "-c", "chmod +x ./compile.sh && ./compile.sh"], timeout=180, check=False)
            (self.output / "business-build.stdout").write_bytes(result.stdout)
            (self.output / "business-build.stderr").write_bytes(result.stderr)
            self.report.update(exit=result.returncode, stdoutSha256=sha256(result.stdout), stderrSha256=sha256(result.stderr))
            if result.returncode: return self
            validate = "import os,stat; p='/workspace/executable'; s=os.lstat(p); assert stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_mode&0o111"
            docker(["exec", "--workdir=/", self.container, "/usr/bin/python3", "-I", "-c", validate])
            docker(["stop", "--time=1", self.container])
            running = docker(["inspect", "--format={{.State.Running}}", self.container]).stdout.strip()
            if running != b"false": raise RuntimeError("Candidate writer did not stop")
            docker(["commit", self.container, self.image], timeout=180)
            self.committed = True
            packet = {"hash": True, "binary": "/workspace/executable"}
            hashed = docker(["run", "--rm", "-i", *restrictions(self.label, readonly=True), "--entrypoint=/usr/bin/python3",
                             self.image, "-I", "-c", HARNESS], data=json.dumps(packet).encode(), timeout=20)
            digest = json.loads(hashed.stdout)["sha256"]
            if digest in TASKS[self.task]["reference_hashes"]: raise ValueError("Candidate equals the forbidden reference")
            self.report.update(built=True, executableSha256=digest)
        except (RuntimeError, subprocess.TimeoutExpired, ValueError) as exc:
            self.report.update(error=type(exc).__name__, detail=str(exc)[:1200])
        finally: self.report["elapsedSeconds"] = round(time.monotonic() - started, 3)
        return self

    def run(self, argv: list[str], stdin: str = "") -> dict:
        if not self.report["built"]: return {"built": False}
        return execute(self.image, "/workspace/executable", argv, stdin, label=self.label)

    def __exit__(self, *_):
        if self.created: docker(["rm", "--force", self.container], check=False)
        if self.committed: docker(["image", "rm", self.image], check=False)
        remaining = docker(["ps", "-aq", "--filter", "label=anyswarm.evaluation=" + self.label]).stdout.decode().split()
        images = [self.image] if self.committed and image_exists(self.image) else []
        self.report["cleanup"] = {"containersRemaining": remaining, "imagesRemaining": images}
        self.report["resourcesReleased"] = not remaining and not images
