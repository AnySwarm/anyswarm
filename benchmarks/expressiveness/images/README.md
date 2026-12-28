# Native session image

Build a local Worker image from one already verified package candidate.

```sh
node benchmarks/expressiveness/images/build.mjs /path/to/candidate.tgz anyswarm-expressiveness:local
```

Build from the same SDK archive installed by the Host. It must contain the native Worker and the version 2 environment relay. An older relay fails the pre-execution health check. BuildKit
mounts the archive read-only during extraction. Only its manifest and runtime
files enter the image, so examples and tests remain outside all image layers. The
builder records its SHA-256, the current source commit and the resulting Docker
image ID. It installs Node.js 24.21.0, Python 3, Git, compilers, Codex CLI 0.180.0,
Pi 1.10.0, DSH 0.3.0-rc.2 and FreeHand 0.1.5 from the recorded immutable source
revision. These optional clients have their own dependencies and licenses.
The AnySwarm package retains zero runtime npm dependencies.

Supply `--freehand-source /path/to/checkout` to use an existing checkout of the
pinned revision. The build uses `git archive` of that commit and excludes local
modifications. `--node-image` selects an explicitly supplied compatible base.
The build contacts package registries and the public FreeHand repository when
the source is absent. It performs no model request and publishes no image.

Runtime routes and credentials arrive through the trusted session input.
The relay creates a private home and workspace for each lease, runs clients as
the unprivileged Worker user and owns resource cleanup. Native executable paths
are under `/opt/anyswarm-backends/node_modules/.bin`, the Pi SDK module is under
`/opt/anyswarm-backends/node_modules/@earendil-works/pi-coding-agent/dist/index.js`,
and FreeHand is `/opt/freehand/bin/freehand`.
