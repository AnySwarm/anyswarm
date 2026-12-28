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

There are 19 vectors and 16 incorrect outcomes across T01–T09. A task's assigned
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
