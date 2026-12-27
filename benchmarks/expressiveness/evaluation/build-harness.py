#!/usr/bin/env python3
"""Install missing checker dependencies before candidates enter offline evaluation.

This deliberately builds distinct evaluator-only images, never task Agent images.
Package acquisition is the only networked step. Tests and candidate code are absent.
"""
from __future__ import annotations
import argparse
import json
import tempfile
from pathlib import Path
from catalog import TASKS, sha256
from isolate import docker

COMMON = 'pytest-timeout==2.4.0 pytest-rerunfailures==16.4'
PANDOC = 'beautifulsoup4==4.15.0 lxml==6.1.3 pypdf==7.3.0 weasyprint==62.3 pydyf==0.10.0 Pillow==12.1.0'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--prefix', required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists(): raise ValueError('Output already exists')
    images = {}
    for task, spec in TASKS.items():
        tag = args.prefix + '-' + task + ':local'
        lines = ['FROM ' + spec['image'] + '@' + spec['digest'], 'USER root',
                 'LABEL org.anyswarm.harness.base=' + spec['digest'],
                 'RUN python3 -m pip install --disable-pip-version-check --no-cache-dir ' + COMMON]
        if task == 'pandoc':
            lines += ['RUN apt-get update -qq && apt-get install -y --no-install-recommends libpango-1.0-0 libpangocairo-1.0-0 libgdk-pixbuf2.0-0 unzip',
                      'RUN python3 -m pip install --disable-pip-version-check --no-cache-dir ' + PANDOC]
        lines += ['ENV PIP_NO_INDEX=1 PIP_DISABLE_PIP_VERSION_CHECK=1',
                  'RUN python3 -m pytest --help | grep -q -- --timeout']
        dockerfile = '\n'.join(lines) + '\n'
        with tempfile.TemporaryDirectory(prefix='anyswarm-checker-deps-') as directory:
            Path(directory, 'Dockerfile').write_text(dockerfile)
            built = docker(['build', '--pull=false', '--tag', tag, directory], timeout=900)
            log = built.stdout + b'\n' + built.stderr
            log_path = args.output.with_name(args.output.name + '.' + task + '.build.log')
            with log_path.open('xb') as stream: stream.write(log)
            log_path.chmod(0o600)
        if task == 'pandoc':
            docker(['run', '--rm', '--network=none', '--read-only', '--tmpfs=/tmp:rw,nosuid,nodev,size=64m', '--user=1000:1000', tag,
                    'python3', '-I', '-c', "import weasyprint; assert weasyprint.HTML(string='<p>dependency probe</p>').write_pdf().startswith(b'%PDF-')"])
        identity = docker(['image', 'inspect', tag, '--format={{.Id}}']).stdout.decode().strip()
        packages = json.loads(docker(['run', '--rm', '--network=none', identity, 'python3', '-m', 'pip', 'list', '--format=json']).stdout)
        images[task] = {'baseImage': spec['digest'], 'image': identity, 'tag': tag,
                        'buildLog': log_path.name, 'buildLogSha256': sha256(log), 'dockerfile': dockerfile, 'dockerfileSha256': sha256(dockerfile.encode()), 'pythonPackages': packages}
    with args.output.open('x') as stream:
        stream.write(json.dumps({'kind': 'evaluator-dependency-images', 'tasks': images}, indent=2) + '\n')
    args.output.chmod(0o600)

if __name__ == '__main__': main()
