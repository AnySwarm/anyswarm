# Legion author Program

`Team` combines an author Policy, policy clock, attached Board and optional shared Git
workspace. The operator supplies the Profile and an integer-millisecond clock.
The tools preserve the pinned source's per-member unread history and joined
activity behavior. `read({unread:true})` ignores `after`; its cursor advances only
after successful formatting. Compact history shows member names, own posts and
reply IDs. Page limits are 1 through 100. `wait({unread:false})` uses a global
activity cursor; omitting it returns recent activity newest first. Supplying it
returns newer activity oldest first. Wait timeouts range from 0 through 25 seconds.

The workspace adapter refuses unresolved merges or dirty tracked files before
fetching. A dirty refusal leaves the private worktree and local remote reference
unchanged. Members commit their checked edits before syncing. Purely untracked
files do not trigger that refusal. A later Git merge can still reject untracked
collisions or actual semantic conflicts.

The Program tracks exact activation IDs. Executor acceptance advances the
first-turn delivery clock. A definite refusal refunds the scheduled round, wake
or final allowance through the original policy's deferred-input path. Accepted
work that fails or is cancelled follows the interrupted-work recovery policy.
An unknown admission ends the run without claiming delivery.
The observer window does not establish what a model provider received. The
Session/native probes retain that separate evidence.

The Board and ordinary policy state are run-local. Restart persistence, remote
process isolation and historical recovery require deployment support. Task
correctness is checked independently of a completed activation.

A pending wake keeps its own message identities independently of the last 100
ordinary notices. Preparing a command reserves its current notices and wake.
Only executor acceptance consumes that batch. Notices arriving while it is
queued remain available to a later turn. Ordinary delivery also consumes its
reserved wake, so a delayed debounce cannot send an empty follow-up. A definite
executor refusal refunds its provisional counters and restores the prior clock
and unsent identities. A restored wake waits for another eligible wake signal or the next
ordinary prompt. New wake IDs merge with the retained set. This retention after a fetched refusal is a local
reliability extension. The pinned source discards those wake identities.

An ambiguous input result or a terminal event without a positive acceptance
receipt fails the policy. It must be reconciled instead of retrying that unknown send. Only explicit pre-admission refusal
codes permit deferral. A provisionally reserved final wake does not prevent a
new alert from being retained while that reservation could still be refused.
If the last available wake is accepted, a concurrent mention stays in the
ordinary window without spending another wake.

If one input in a due batch fails, commands after it have not reached admission.
Later reservations in that batch are returned to idle. Earlier admitted commands
retain their identities and are never replayed as part of that refund.

The author entry uses `definePolicy` and `defineMedium` declarations. Setup spawns
each peer with its selected Board and Git access, then submits the first round.
Reliable Host events carry exact member generation and turn identity; diagnostic
records and observation cursors have no role in cadence or completion. Each
`accepted` event advances the shared first-delivery clock, a `refused` event
refunds its reservation, and an accepted `failed` or `cancelled` turn enters
stuck recovery. A late terminal for a closed turn is ignored.

The Host schedules cancellable one-second ticks by default (`tickMs` is an
operator option). Its injected `now` is also the Board clock. Controlled callers
retain `advance(handle)`, which awaits `handle.tick()` on the same serial queue
as the receipt callbacks. This keeps manually advanced acceptance probes and
automatic deployment cadence on one policy. A queue FULL refunds that command
and allows other due recipients to proceed. Any other submission error refunds
only later unsubmitted reservations before failing the run; earlier submitted
turns retain their identity. Final stop uses the Host's confirmed-stop operation
before completion is reported.
