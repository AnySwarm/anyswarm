# Security Policy

## Trust model

These deployment notes cover the Program SDK in this checkout. For a released
version, consult the security policy at its tag.

The CLI imports the Program module as executable code. Trust the module, its
dependencies, Host configuration, callbacks, adapters and child commands before
running them. The Host checks Run membership, active turns and grants for
operations submitted through an Agent port. In-process code shares the Host's
privileges and can access resources outside that port.

The Linux supervisor tracks and stops child processes. A leased directory gives
a command a workspace. Neither mechanism isolates untrusted code from the host,
other files or the network. Deploy separate isolation and resource controls for
untrusted workloads. Treat model output and remote responses as untrusted data.

Configure endpoints and credentials in the deployment. Use TLS across untrusted
networks and enforce network policy separately. Gateway limits cover only
requests sent through that Gateway. A Codex session uses its configured provider
directly. Keep secrets out of CLI arguments, Program inputs and public reports.

Protect private state databases, workspaces, snapshots, model history, logs and
Run records. Limit access to their owner and review any data before sharing it.
Keep credentials, raw prompts and private operational data out of public issues
and commits.

## Supported versions

Security fixes target the current stable API line. Use its newest published patch,
listed on the [release page](https://anyswarm.github.io/anyswarm/docs/latest/).
Older API lines do not have a guaranteed backport schedule. A fix may require an
upgrade. Reports about older versions are still useful when the current release
may be affected.

The npm `next` channel and source candidates are development previews. They are
not a supported stable release. Include their exact version and source commit
when reporting a problem. For a local archive, include its SHA-256 as well.

## Reporting a vulnerability

Please **do not** open a public GitHub Issue for security vulnerabilities.
Examples include unauthorized access across Runs, use of a revoked Agent
port, leaked Gateway credentials and access to another lease's artifacts.

Instead, report vulnerabilities privately through [GitHub Security Advisories](https://github.com/AnySwarm/anyswarm/security/advisories/new) on `AnySwarm/anyswarm`. Include the following details.

- Affected `@anyswarm/core` version or commit SHA
- Minimal reproduction steps and host configuration
- Potential security impact and any suggested mitigation
