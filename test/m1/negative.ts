import type { Recovery, AgentPort, Agent, Medium, ReadSide, Sub, RecordReader } from '@anyswarm/core/build';
declare const p: AgentPort, a: Agent, m: Medium, s: Sub, r: ReadSide, view: RecordReader;
// @ts-expect-error Agent cannot mount arbitrary code.
p.mount('untrusted', {});
// @ts-expect-error Must name a delegated rule, not supply a Profile.
p.spawn({ profile: 'root' }, { requestId: 'x' });
// @ts-expect-error A Monitor without a control port cannot stop a participant.
r.stop(a, { requestId: 'x' });
// @ts-expect-error The reader cannot invoke a Medium.
view.invoke(m, 'claim', {}, { requestId: 'x' });
// @ts-expect-error An Agent may not grant an arbitrary list of actions.
p.bind(a, 'assist', ['admin'], { ifVersion: 0, requestId: 'x' });
// @ts-expect-error Delivery acknowledgements need a subscription, not a Medium.
p.ack(m, 'proof', { requestId: 'x' });
// @ts-expect-error No implicit starting position.
p.wakeOnSelf({ source: { medium: m, topic: 'work' } }, { requestId: 'x' });
// @ts-expect-error Agent cannot arbitrarily wake another Agent.
p.activate(a, 'hello', { requestId: 'x' });
declare const recovery: Recovery;
// @ts-expect-error Reopening records does not permit new business inputs.
recovery.input(a, 'retry', { requestId: 'x' });
// @ts-expect-error A binding change needs a version, even on its first write.
p.bind(a, 'assist', 'read-drafts', { requestId: 'x' });
