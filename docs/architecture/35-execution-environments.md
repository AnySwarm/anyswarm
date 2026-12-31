# 35. Execution environments

The [environment entry](../../src/environments/index.ts) implements the deployment side of the [session contract](../../src/contracts/session.ts). A Program still uses the same Host, Agent identities, bindings and receipts. The environment supplies a Provider, runs one trusted command in the member's project, stops its writers, reads a stopped file and releases the resource. It does not make business decisions or open a second Swarm Host.

## Configuration and ownership

`localWorktree` requires an absolute private registry `root`. An optional `repository` and `revision` select an immutable commit, with `HEAD` as the default revision. With a repository and no shared selection each member receives its own detached worktree. Source working tree changes, the source index and its branch remain untouched. Without a repository the private project starts empty. `projectsRoot` and `user` are deployment options used by the isolated relay. Ordinary local deployments run trusted commands under the operator's identity and provide no filesystem or network isolation.

Only the built-in [Darwin deployment](30-swarm-program.md#darwin-controlled-supervision) can combine the directory lifecycle with the supervised native transport. The underlying worktree refuses arbitrary commands. Both borrowed and managed project bindings retain existing stamp and overlap checks.

`dockerEnvironment` requires a prebuilt local `image`. It never pulls an image. `network` can name an existing internal Docker network. If omitted, the adapter creates a labelled internal network derived from its registry path. Host networking and another container's network namespace are rejected. The `docker` executable defaults to `/usr/bin/docker`. Resources default to two CPUs, 4 GiB memory and 256 processes per member. Docker accepts a memory string such as `4g`. The default relay command is `/usr/bin/node /opt/anyswarm/dist/src/environments/relay.js` and its port is 49321.

`openSandboxEnvironment` requires the lifecycle `endpoint` and `image`, with an optional API key supplied by the deployment. HTTPS is required except for literal loopback and localhost. The path is normalized to `/v1`. Resources default to `2000m` CPU and `4Gi` memory. The default lifetime is 7,200 seconds and must cover preparation, work, export and cleanup. The same relay command and port are used. The adapter requests an explicit network policy. Without a configured policy, outbound IPv4 is denied. A deployment can supply a nonempty IP and port allowlist with default action `deny`.

Both remote environments use an absolute mode-0700 registry. `startupMs` defaults to 30,000 milliseconds and `stopMs` to 5,000 milliseconds. It contains a persistent deployment ID, a non-secret configuration fingerprint and allocation rows with the Agent, request identity, resource scope, ephemeral control token, resource ID and endpoint URL. Reopening a registry with a different image, endpoint, command or network configuration conflicts. The registry is written by atomic replacement with mode 0600. OpenSandbox management headers are supplied from the deployment closure on each request and are never stored there. A released row clears its ephemeral token. Existing rows containing old endpoint header fields are rewritten without them. This registry supports resource reconciliation, not continuation of arbitrary application code or replay of billable model work.

The optional `observe` callback receives `allocated`, `stopped` and `released` facts with the Provider name, actual container or sandbox ID and allocation scope. It receives no endpoint credentials. Observer exceptions do not change ownership. An allocation event follows readiness and initialization. A release event follows authoritative absence at the underlying Provider.

## Allocation and execution order

A private local allocation first reserves its Directory Provider lease. The adapter then creates `project` and `home` beneath the lease, or beneath the explicit project parent. With a Git source it resolves the requested commit and adds a detached worktree. The member's home persists independently of each activation. Setup failures retain the lease for cleanup. Repeated allocation with the same Agent and request returns the same resource. Changed request identities conflict.

A checkout can start additional processes through repository hooks. The adapter creates the private home before checkout and uses the same Linux process supervisor for `git worktree add` as for later native commands. Git runs as the operator with the supplied PATH and that private HOME. Its output has no application port. The supervisor tracks the lease writer, reaps detached hook descendants and handles allocation cancellation before the project is offered. This still requires a trusted repository and hooks. Code that runs in the operator account can affect other files or services outside the process tree.

The same local adapter can discover a reserved lease while preparation is still running. Preparation includes asynchronous filesystem work outside the checkout process. During that interval, `stop` and `Provider.stopWriters` return `unknown`, file export rejects with `CONFLICT`, and release returns `unknown` while retaining the lease. Release also fences the pending allocation and any future execution. A successfully prepared but fenced allocation rejects with `CONFLICT`. An aborted allocation rejects after preparation settles, without treating cancellation as proof that Git has stopped. A failed preparation clears the preparation guard only when its asynchronous work has settled. In either case, discovery and a later stop/release retry remain available to remove the partial worktree and its Git metadata. This guard belongs to the owning adapter instance. Use a fresh adapter for reconciliation only after the previous owner has stopped.

A remote allocation writes the intended scope and random control token before contacting the Provider. Scope values fit OpenSandbox's 63-character metadata limit. The adapter searches for an existing resource with the same scope, creates at most one when none is discovered and verifies returned ownership. A timed-out creation remains eligible for metadata reconciliation. While the same adapter is still initializing the resource, discovery and release return `unknown`. The caller can retry after initialization settles. This also covers a repeated allocation request for the same lease. Deletion persists `deleting` before any lookup, blocking new allocations during removal. An owned resource whose relay is unavailable can still be discovered and deleted. The adapter never treats a different scope or generation as the requested member.

Docker runs a root control relay in one container per member. The root filesystem is read-only. Private tmpfs mounts hold the default project, home, registry and temporary files. `/workspace` and `/tmp` explicitly permit execution, while `nosuid` and `nodev` remain enabled. Private mode has no Host mounts. Shared mode adds just the verified project described below. The relay is reached directly through its internal bridge address, without a public port mapping. Container root retains only SETUID, SETGID, CHOWN, KILL and DAC_OVERRIDE so it can prepare and supervise a different user. Actual native commands run as UID/GID 1000 and lose root capabilities.

OpenSandbox creates the same relay as the sandbox entrypoint. Lifecycle requests are authenticated and reject redirects. The adapter asks for a server-proxied port endpoint and verifies that it stays on the configured lifecycle origin and the selected sandbox's proxy path. Returned data-plane credentials are held in memory. It does not infer a remote endpoint from an operator-controlled hostname override.

The [relay entry point](../../src/environments/relay.ts) starts one [control service](../../src/environments/relay-server.ts) for the resource. The control client requires `version: 2` from the authenticated health check before it sends the Agent and allocation request to `init`. An incompatible relay fails with `CONFLICT` before command execution. The Provider can still find and delete the resource by ownership metadata. The relay initializes exactly one local lease and rejects conflicting ownership. The root-only relay token is removed from its environment before any child starts. Its registry stays under `/var/lib/anyswarm`, while the default private project and home are under `/workspace/projects`. The native user cannot read the root relay's `/proc` environment or private registry. The model account used by a native backend must be a separately scoped credential supplied by the session layer.

For every `execute`, the Host sends a trusted absolute command, arguments, explicit environment and the first input line. The command always starts in the same member project. The supplied `HOME` is replaced with that member's private persistent home. Commands are validated before launch. The environment permits only one active command per lease.

[Local execution](../../src/environments/local.ts) calls the existing Linux `processExecutor`. Its private Python supervisor owns the process tree using pidfd, child adoption and positive termination checks. The [command translator](../../src/environments/command-worker.ts) receives the supervisor's private line protocol, starts the native command and passes it only the application input. Each native stdout line is sent through a single bounded callback. Its returned string becomes the next stdin line. The native command never receives the translator's AgentPort or private supervisor pipe. Native stderr is not added to the public Run record.

For remote execution the [control client](../../src/environments/remote.ts) posts to `execute` and consumes newline-delimited response frames. Every invocation has a fresh execution identity. Each line has that identity and a monotonic sequence number, so a late reply from an old activation cannot complete a new callback. The client awaits its session handler and posts the response to `reply`. The relay uses the same locally supervised command path. Terminal frames report `settled`, `failed` or `unknown`. Missing terminal frames produce `unknown` unless a subsequent stop proves termination.

### Ordering remote commands

The client persists a per-lease `order` in the private registry. It starts at zero after the first initialization. Repeated allocation and reopening keep the counter. Each `execute` or `stop` reserves the next integer under the registry lock before sending the request. Order numbers can have gaps when a transmission fails. They do not authorize business effects or replace Host request identifiers.

After receiving and decoding the full request, the relay compares its order to the largest one it has admitted for that lease. It rejects an equal or older number with HTTP 409. Only an idle relay can start execution. A stop advances the counter before interrupting a writer, prevents new execution while stopping and returns the order with its observed status. A positive stop requires the matching order. If a stop arrives before an earlier execution body finishes, that execution can no longer start. A delayed stop also cannot cancel a newer turn. On shutdown the relay blocks admission and stops its current writer before closing the listener. The relay holds this counter in memory for its lifetime. Replacing a sandbox or restarting its service during a Run is outside the supported lifecycle.

## Bounds, cancellation and files

Application input and returned callback strings are single protocol lines. Native JSON messages can contain escaped newlines. The supervised protocol allows at most 1,024 line callbacks and 16 MiB in each direction for one activation. These are transport bounds. They do not count or cap upstream model requests. The Host's model and work-window policy is configured separately. Remote response streams and exported files are also bounded by bytes. The relay counts the original HTTP body bytes up to 16 MiB and decodes UTF-8 incrementally, preserving multibyte characters across chunk boundaries. It rejects invalid or incomplete UTF-8 before using a command or reply.

An aborted input signal requests stop. The native process, translator and detached descendants must be observed stopped before the execution permit can be reused. The public `stop` method can recheck a previous unknown status. Concurrent stop requests for one lease join the same operation. The remote stop deadline includes Provider verification. An expired verification cannot later issue a control request against a new activation. A stop timeout returns `unknown` and keeps the resource owned. The adapter does not use receipt of a signal or loss of a socket as proof of process termination.

Private file export requires no active execution and a successful stopped-writer check. Paths are nonempty relative paths without traversal. Every component is checked for symlinks. The file must be an ordinary single-link file within the project and below the requested size limit, which is at most 16 MiB. The reader checks identity, length and modification time before and after a bounded read. It rejects links, a changing file or an oversized result. Applications needing directory archives should create an ordinary bounded archive in the stopped project or implement a dedicated ArtifactSink.

A fresh local adapter can find an existing lease, reconstruct its private project and home paths, and clean a stopped worktree without leaving source Git metadata. A failed revision preparation remains discoverable and can release its unused lease. A local release fences further execution, stops the session, removes only the owned Git worktree and then releases the Directory Provider lease. Source repositories and user files are preserved. A remote release records `deleting`, deletes only the resource with matching metadata and confirms absence through Docker inspect or the OpenSandbox lifecycle API. Deletion also terminates a resource whose relay is unreachable. Retries use the same row. Unknown deletion remains owned. An adapter-created Docker network is removed only after its containers are gone. Externally provided networks remain with their owner.

## Verification and limitations

The [local tests](../../test/cutover/environments/local.test.ts) exercise private file and home continuity, source working tree preservation, cancellation during a checkout, detached hook and command cleanup, export limits and symlink rejection. The [relay tests](../../test/cutover/environments/relay.test.ts) split a multibyte character across real HTTP writes and hold a command body until a stop has returned. They check the stopped workspace and the next execution. The [lifecycle fixture](../../test/cutover/environments/remote.test.ts) exercises the public OpenSandbox factory, metadata ownership, actual callback replies, generation checks, stopped-resource discovery, idempotent release and credential-free registry persistence.

The explicit [environment probe](../../test/cutover/environments/probe.ts) requires an image containing the packaged relay. It performs no model requests. It runs four real activations in Docker or OpenSandbox, checks UID 1000, persistent files and home, denied root-control reads, executable workspace files, writable temporary storage, detached-child termination, bounded export and Provider-confirmed cleanup. Set `ENVIRONMENT_PROBE_IMAGE`. Select `docker` or `opensandbox`, and supply the lifecycle endpoint and credentials for the latter. Credentials may be loaded by the probe from an operator-selected private file and are never printed.

A local OpenSandbox 1.2.1 deployment was also probed with a model-style authenticated HTTP listener bound only to a private bridge address. A nonempty allow rule for the chosen IP and TCP port plus default action `deny` allowed that request and blocked another listener port. An explicit all-IPv4 deny rule combined with a port allow was found to take precedence in that deployment's nftables ordering. Deployments should inspect and test the effective network policy. The API policy object alone does not establish enforcement.

These environments advertise no generic isolation or egress capability merely from their configuration. Provider and image behavior must be checked in the selected deployment. They do not supply cross-host recovery, sandbox snapshots, distributed leases, arbitrary runtime SDK packages, a model account, or whole-directory export. Different source repositories, images, installed clients and network policies remain explicit deployment choices.

## File and network canaries

The [boundary probe](../../test/cutover/environments/boundaries.ts) puts two
live members in the same deployment. It tries to read and change synthetic
private files belonging to the other member, the host and a checker. It also
tries a permitted listener, another host port and a peer listener, then repeats
the connections from a native child. These are disposable markers, never
real account files or third-party services. The probe checks resource
disappearance after release. Run the baseline and the optional
`--restricted` variant separately.

Trusted worktrees share operator permissions. In the experiment's bubblewrap
variant the project and home are the only writable persistent files and
the native code host is mounted read-only beside the client. The network is
still shared. Docker's internal bridge with inter-container communication
off still allows host gateway ports. OpenSandbox delegates address and
port filtering to its network service. The [experiment launcher](36-expressiveness-verification.md)
adds inherited Linux TCP restrictions inside all three deployments. Neither
a successful canary nor a provider label establishes general security
against hostile processes.

Use one active owner per remote registry root. The adapter writes the
private `environment.json` file by atomic replacement under a short
`BEGIN IMMEDIATE` lock on `registry-lock.sqlite`. The lock database has
no application tables or credentials. Opening the registry sanitizes
persisted endpoint headers. Each write compares the last observed file
bytes under that lock. A stale adapter cannot overwrite another owner's
newer inventory, and lookup returns unknown on a stale snapshot. Stop
conflicting deployments and reopen the registry to reconcile. No lock
is held over network I/O. The adapter does not arbitrate simultaneous
operators of an active remote process.

The stopped file reader rejects nonregular entries before opening the
file. Its final descriptor uses nonblocking, no-follow flags so a FIFO
cannot hold the reader waiting for a writer.

Before advertising a local writer as active, the adapter constructs the
process supervisor and checks its deployment. A missing supervisor file at
that point fails the invocation without creating a writer. Ordinary stop
and release remain available. A cancellation observed during dispatch also
enters the interrupt path when the listener is attached. Once a process
might have started, clearance still requires positive stop evidence.
Keep installations immutable while running. A source build replaces its
local `dist` directory and must not run concurrently with a client using
files from that same directory.

## Shared local projects

Call `prepareWorkspace` explicitly from trusted deployment code. Borrowed mode verifies an existing absolute canonical directory and never imports, cleans or changes permissions there. A borrowed selector matching the data subtree of a managed project must also pass the original managed identity checks and take its writer lock. Managed mode requires a private user-owned 0700 root. A new random ID names a control directory with an identity file, a data directory and, while reserved, a writer directory. Reopening requires that ID and the original data device, inode and birth time. A seed alongside an ID is rejected. The trusted Host has direct access to `project.directory` with zero compute. Keep all registry roots, credentials and private configuration separate.

Creation stages an empty tree or an explicit list of up to 10,000 working-tree files, 16 MiB each and 128 MiB total. It rejects overlapping input and storage, duplicate or non-relative names, links, special files, Git administration, common credential names and private configuration paths. The owner must review approved contents for secrets. Input fingerprints include identity, mode, size, modification and change times. Reads use bounded regular-file descriptors. The importer rechecks the manifest, writes private copies with the execute bit where applicable, then renames the staged directory into place. Failure discards staging. The optional meter observes preparation, seed attempts, actual copied bytes and private Git checkout walks.

A shared allocation writes a marker inside the private lease registry and skips checkout. The private root owns HOME, TMPDIR, supervisor records and native state. Only the command cwd points at the verified project. A rediscovered shared lease is cleanup-only. Release stops the exact writer, skips Git removal for shared members and removes only the owned private root. For a separate projectsRoot it checks the recorded directory identity first. After writer stop and any private Git or separate-root teardown, the adapter removes its live entry before calling DirectoryStore.release. A failure during stamped deletion leaves a deleting row. A retry enters the store directly, which checks the lease, stamp and absence of writers. Discovery of a deleting lease skips live registration. A shared member cannot export a stable file, even after its own stop. A stable whole-tree copy requires an exclusively held, quiescent managed project. The Host must exclude new Runs and external writers for the duration. No automatic snapshot, copy-back or project deletion occurs.

After building, `npm run test:workspace` runs the dynamic [probe](../../test/cutover/workspace/probe.ts) and [fault matrix](../../test/cutover/workspace/faults.ts). They exercise live rename and reply, private HOME continuity, zero-lease Host edits, late joins, reopen and reconciliation. The local driver separately inspects the lease database and private roots.

## Same-host Docker Workspaces

| Deployment | Private project | Borrowed | Managed |
| --- | --- | --- | --- |
| Trusted Linux localWorktree | Default | Direct | Direct |
| Same-host Linux Docker | Default tmpfs | Rejected | Explicit managedRoot, one bind per member |
| Other Docker deployments or OpenSandbox | Private only | Rejected | Rejected |

The [Docker adapter](../../src/environments/docker.ts) exposes shared allocation only with an absolute managedRoot separate from the remote registry. The Host and native user must both use UID/GID 1000. The adapter rejects a remote endpoint, non-default context, Docker user namespace remapping and rootless mode, then pins Docker commands to the local Unix socket. Use trusted Host directories and an administrator-controlled image. The deployment is responsible for protecting the control root and reviewing project contents. Preflight verifies that the local image exists before recording a lease or creating a network. Create failures discard raw CLI arguments containing private relay credentials. Preflight checks the canonical private root, ID and data path, ownership, permissions, storage identity, effective Host read/write/search access, known top-level private paths and nested mounts. It does not recursively scan or change permissions on every join.

The [remote adapter](../../src/environments/remote.ts) persists the project ID, canonical source, directory identity, rw mode and workspace-v1 protocol alongside the existing allocation row before container creation. Changing the project on a repeated request conflicts. The private configuration digest stays unchanged when managedRoot is omitted. The project path is confined to deployment state. The member receives no Host mount argument. The scoped container label and project ID are checked against the row. Only the data subtree is mounted read/write at `/project` with recursive binds disabled. Container creation, startup, discovery, execution, stop and removal check actual Docker ownership and mount metadata. Unexpected source, target, type, mode, additional mounts or stale identity cannot authorize dispatch or destructive removal.

A shared relay enters /project and tests read, write and deletion with the native UID before serving requests. Its authenticated version 2 health response includes workspace-v1, the project ID, real directory, device/inode/birth identity and rw access. The Host compares all fields before init. Init checks the project ID again and opens one local shared cwd with private per-lease HOME and TMPDIR. Old version-only replies are accepted for private mode only. Execution reserves its order before asynchronous inspection so a newer stop fences delayed work. The local relay rechecks cwd before each turn. Both sides reject stable file export for a shared lease.

The CLI bounds each Docker invocation to 30 seconds. Cancellation during shared create allows the issued create to settle, then prevents startup. Lost replies and partial starts use the original scope to find the exact resource. A missing or ambiguous lookup without a confirmed resource ID stays unknown. Verified stopped containers can be removed without a working relay. Unknown ownership retains the reservation. Network creation and empty-network removal coordinate across active creators and concurrent releases within the adapter. A late release can find both its container and the owned bridge already gone. After confirming container absence the driver accepts Docker’s “no such network” or “network … not found” only for the exact expected bridge name. A daemon socket error or any other ambiguous inspection keeps cleanup pending for retry. Removing a member never removes persistent data. A Host crash preserves the managed ownership records and private registry for inspection. Reopening the data does not restore a native session.

After building, set ENVIRONMENT_PROBE_IMAGE to an immutable local relay image. Run `npm run test:workspace:docker` for the [real Docker driver](../../test/cutover/workspace/docker.ts). The positive probe and lifecycle faults use exactly the same functions as local. Negative controls alter the Docker create request before it reaches the daemon and use a separate test label for teardown of mounts that the Runtime refuses to own. The private environment probe remains available.

## Docker reconciliation and silent commands

The Docker driver records a new allocation as unissued in the private registry. Network preparation and mount verification happen before submission. A synchronous callback persists issued immediately before calling Docker create. Cancellation or a missing configured network before this step can be reconciled by an empty lookup. The remote adapter clears the token and marks the row released. The lookup rechecks the registry and any concurrent allocation after awaiting Docker. Discovery that raced an initializer cannot clear its row. After submission, an empty lookup without a recorded container ID remains unknown. Repeated requests cannot submit a second create on that uncertain row. A single matching result can still be reclaimed. Old records without submission evidence use the conservative path.

For a previously admitted member, the driver rechecks container ID, labels and mount and distinguishes a terminal exit from an owned resource. Terminal means exited, no running process or PID, no pause, restart or dead flag, and no automatic restart policy. This is enough for a stop observation even if the relay has exited. The registry records that evidence before release. Removal checks the identity and exit state again and uses non-forced removal for a terminal observation. A restart invalidates the proof. A paused, restarting or ambiguous resource remains pending. Generic owned status does not prove a stopped writer.

The HTTP client opts into heartbeats on each execute request. The relay flushes response headers after admission, then sends a frame with type heartbeat and that execution ID every 30 seconds while connected and writable. It stops the timer when execution ends or the connection closes. The client checks the ID and exact frame shape and discards the frame before sequencing command output. Heartbeats consume transport bytes within the 16 MiB limit. They do not produce callbacks, change progress, extend deadlines or prevent cancellation. Older clients receive no heartbeat frames. Upgrade the relay image as well as the client for long commands.

With the updated local image selected, run `npm run test:workspace:long` for the real-clock [Docker test](../../test/cutover/workspace/long-docker.ts). Two commands run for 310 seconds under a 340-second deadline, one entirely silent and one with an initial line. Explicit cancellation and a short deadline are separate controls. This verifies transport inactivity handling independently of the interactive owner soak.
