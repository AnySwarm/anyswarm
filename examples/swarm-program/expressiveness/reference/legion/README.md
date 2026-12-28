# Legion author Program

`Team` combines a Program, policy clock, attached Board and optional shared Git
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
An unknown admission or observer error ends the run without claiming delivery.
The observer window does not establish what a model provider received. The
Session/native probes retain that separate evidence.

The Board and ordinary policy state are run-local. Restart persistence, remote
process isolation and historical recovery require deployment support. Task
correctness is checked independently of a completed activation.
