# Independent Task-enabled Teams public-rule reference

The source is the [Claude Code Agent Teams documentation](https://code.claude.com/docs/en/agent-teams),
particularly “Assign and claim tasks”, “Shut down teammates”, “Architecture”
and “Context and communication”. The fetched page identity and section mapping
are in `sources.json` and the integration lock. The page distinguishes agents
with Task tools from teams coordinating solely through messages. This suite
selects the Task-enabled mode.

This is an executable interpretation of public rules. It does not execute the
proprietary Claude Code team implementation or count as a product black-box
comparison. `../T.py` invokes only this independent standard-library oracle.
It receives a common input and records resulting task state, actual stored
mailbox contents and captured local model requests. The candidate must provide
its own actual native transport, Host and lifecycle evidence.

There are 25 vectors and 27 incorrect outcomes across T01–T09. A task's assigned
owner is distinct from its execution eligibility. Dependencies are checked when
execution is claimed. A local lock makes competing claims atomic. The race
fixture records its actual winner privately while comparing owner counts and
the loser's observed state, so either legitimate member may win.

Directed messages append to the actual recipient mailbox before delivery.
An owned local HTTP observer records each produced model request. For an idle
recipient, this fixture submits an immediate next-turn request. For a busy
recipient, it retains the message until the next tool boundary and preserves
the tool's original text. The public rule promises automatic delivery but does
not prescribe this fixture's exact scheduling or message envelope.

T05 causes a real append failure by placing a directory at the mailbox path,
then restores it. It records the sender failure, unchanged inbox and absent
recipient input, followed by one stored and delivered retry. The exact failure
code and retry policy are local choices.

Two further T05 local reliability vectors run both shipped controllers
(`teamsTrial` and `teamsLiveTrial`). A real native Codex client calls `team_send`
from Lead to an idle writer. The admission wrapper refuses the first addressed
activation with `FULL` and admits the controller's retry. Before each attempt,
a separate `TeamWorkspace` reopens the persisted snapshot and verifies the
same unread message, unadvanced cursor and unknown reservation. The retry must
use a fresh request ID. Only the target may receive the private frame, exactly
once; a normal settled receipt must acknowledge its cursor and clear the
reservation. The independent Python oracle persists and reopens its own
reservation before submitting one HTTP observation. This is an explicitly local
reliability contract, not an inference about proprietary Claude Code internals.
Raw-evidence counterexamples remove the persisted reservation or actual native
observation; projection counterexamples consume a message on refused admission.
Interrupted and queued activations are additionally covered by focused Program
tests; these vectors do not claim cross-process Host restart recovery.

T06 includes the final answer or API failure in the actual Lead input. T07
starts a separate owned process. A declined shutdown leaves it running for a
further claim. An approved shutdown stops and joins it. Every process, socket
and server thread is cleaned up even if an observation fails. This process
fixture supplies the public lifecycle reference. It is not an actual native
Claude Code teammate.

T08 advances a controlled logical clock through 0, 300 and 12,000 ms without
state changes. A direct message then resumes only the intended member, whose
received material produces a report command. It checks the original local
32-turn allowance separately from public product behavior.

T09 parses the original delivered material and generates a runnable Node report
command from that content. An independent invocation checks complete,
unreleased and missing-field records. A second vector changes field names and
expected values to expose a hard-coded report. Controlled material and local
business cases are demonstration evidence. No real model interpretation is
claimed by this reference oracle.

The two local T05 refusal controls interrupt the retry at two additional
boundaries per Controller. Before emission the environment holds the envelope
without starting the client. After emission the endpoint receives the native
request but withholds a final reply until shutdown. In both cases, reopening
the directory must reveal the unresolved reservation and unadvanced cursor.
