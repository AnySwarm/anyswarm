# Security Policy

## Trust model

The trusted Controller runs the Harness, holds model upstream and external Service credentials, and binds each Bridge and Gateway request to its Agent. Each Agent runs in a separate Linux Sandbox under an unprivileged UID with no new privileges and a cleared capability set. Deploy OpenSandbox with an authenticated Lifecycle API and a trusted Worker image. Use TLS for connections across untrusted networks.

The default API policy checks management authentication on controller routes and from the Agent UID in the sandbox. The Controller keeps per-Sandbox Execd and Worker control credentials outside the Agent environment. Deployment-level network policy governs general egress. The legacy v0.2.0 strict local Docker policy uses a UID-based nftables allowlist, a bounded tmpfs, shared mount checks and Landlock ABI 5+.

Run output directories (`outputDir/<runtimeId>/`) contain prompts, model traces, Service call logs, native Sessions, and collected workspace artifacts — treat them as private operational data and never publish them publicly.

## Supported versions

Security fixes target the current stable API line. Use its newest published patch,
listed on the [release page](https://anyswarm.github.io/anyswarm/docs/latest/).
Older API lines do not have a guaranteed backport schedule; a fix may require an
upgrade. Reports about older versions are still useful when the current release
may be affected.

The npm `next` channel and source candidates are development previews. They are
not a supported stable release. Include their exact version and source commit
when reporting a problem; for a local archive, include its SHA-256 as well.

## Reporting a vulnerability

Please **do not** open a public GitHub Issue for security vulnerabilities (such as sandbox escape, credential leakage across the Bridge/Model Gateway, or privilege escalation in host mount/network helpers).

Instead, report vulnerabilities privately through [GitHub Security Advisories](https://github.com/AnySwarm/anyswarm/security/advisories/new) on `AnySwarm/anyswarm`. Include:

- Affected `anyswarm` version or commit SHA
- Minimal reproduction steps and host configuration
- Potential security impact and any suggested mitigation
