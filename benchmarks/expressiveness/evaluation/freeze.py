"""Freeze regular source bytes without executing candidate code on the host."""
from __future__ import annotations

import gzip
import os
import stat
import tarfile
from pathlib import Path

from catalog import TASKS, sha256

MAX_BYTES = 8 * 1024 * 1024
MAX_FILES = 4096


def freeze(source: Path, destination: Path, task: str) -> dict:
    source = source.resolve(strict=True)
    destination = destination.resolve()
    if not source.is_dir() or destination.is_relative_to(source):
        raise ValueError("Use a source directory and a separate artifact destination")
    entries = []
    size = 0
    for parent, directories, files, parent_fd in os.fwalk(source, follow_symlinks=False):
        directories[:] = sorted(name for name in directories if name not in (".git", "__pycache__"))
        for name in directories:
            if (Path(parent) / name).is_symlink(): raise ValueError("Source directory links are unsupported")
        for name in sorted(files):
            if name in (".git", "__pycache__"): continue
            path = Path(parent) / name
            relative = path.relative_to(source).as_posix()
            if relative == "executable": continue
            info = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError("Source must contain ordinary unlinked files")
            size += info.st_size
            if size > MAX_BYTES or len(entries) >= MAX_FILES:
                raise ValueError("Source exceeds the 8 MiB or 4096 file archive bounds")
            # O_NOFOLLOW and a second identity check close a final-component swap.
            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=parent_fd)
            try:
                check = os.fstat(fd)
                if (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns) != (check.st_dev, check.st_ino, check.st_size, check.st_mtime_ns):
                    raise ValueError("Source changed during freeze")
                with os.fdopen(fd, "rb", closefd=False) as stream: data = stream.read(MAX_BYTES + 1)
            finally: os.close(fd)
            if len(data) != info.st_size: raise ValueError("Source changed during freeze")
            digest = sha256(data)
            if digest in TASKS[task]["reference_hashes"]: raise ValueError("Reference bytes cannot enter a candidate")
            entries.append((relative, data, bool(info.st_mode & 0o111), digest))
    if not any(name == "compile.sh" for name, *_ in entries): raise ValueError("Missing root compile.sh")
    import io
    with destination.open("xb") as target:
        with gzip.GzipFile(fileobj=target, filename="", mode="wb", mtime=0) as compressed:
            with tarfile.open(fileobj=compressed, mode="w|") as archive:
                for name, data, executable, _ in sorted(entries):
                    item = tarfile.TarInfo(name)
                    # Preserve deterministic bytes with a date supported by ZIP in all time zones.
                    item.mtime = 946684800  # 2000-01-01 UTC
                    item.size = len(data)
                    item.mode = 0o755 if executable else 0o644
                    archive.addfile(item, io.BytesIO(data))
    return {"sha256": sha256(destination.read_bytes()), "bytes": size, "files": len(entries),
            "inventory": {name: digest for name, _, _, digest in sorted(entries)}}
