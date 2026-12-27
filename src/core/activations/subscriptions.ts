import { randomUUID } from 'node:crypto';
import { reject, same } from '../../contracts/commands.js';
import type {
  Activation,
  Agent,
  CommandFailure,
  Cursor,
  Fact,
  Page,
  StartAt,
  Sub,
  Subscription,
  Topic,
  Wake,
} from '../../contracts/sdk.js';

export interface Sources {
  version(agent: Agent, source: Topic): number | undefined;
  position(source: Topic, after: StartAt): { after: Cursor; through: Cursor };
  page(source: Topic, after: Cursor, through: Cursor, limit: number): Omit<Page, 'proof'>;
  emit(
    kind: string,
    fields?: Partial<Pick<Fact, 'subject' | 'actorId' | 'operationId' | 'attemptId' | 'causes' | 'data'>>,
  ): void;
}

// Read positions are opaque outside their source. Each subscription tracks one
// contiguous prefix independently, even for two subscriptions by the same actor.
export class SubscriptionState {
  readonly agent: Agent;
  readonly ref: Sub;
  readonly source: Topic;
  private readonly sources: Sources;
  private readonly grantVersion: number;
  private acked: Cursor;
  private through: Cursor;
  private status: 'live' | 'cancelled' | 'gap' | 'blocked' = 'live';
  private retries = 0;
  private proof?: { activation: Activation; from: Cursor; to: Cursor; token: string };

  checkpoint(interrupted: boolean) {
    return {
      ref: this.ref,
      source: this.source,
      acked: this.acked,
      through: this.through,
      version: this.grantVersion,
      retries: this.retries,
      status: this.status,
      interrupted,
    };
  }

  constructor(
    sources: Sources,
    agent: Agent,
    spec: Subscription,
    version: number,
    prior?: ReturnType<SubscriptionState['checkpoint']>,
  ) {
    this.sources = sources;
    this.agent = agent;
    this.ref = Object.freeze({
      kind: 'subscription',
      run: agent.run,
      generation: 1,
      id: prior?.ref.id ?? randomUUID(),
    });
    this.source = spec.source;
    this.grantVersion = version;
    if (prior) {
      if (prior.version !== version || prior.ref.run !== agent.run || prior.status === 'cancelled') reject('CONFLICT');
      this.acked = prior.acked;
      this.through = prior.through;
      this.retries = prior.retries;
      this.status = prior.status;
      this.record('subscription.created');
      this.refresh();
      return;
    }
    const { after, through } = sources.position(this.source, spec.after);
    this.acked = after;
    this.through = through;
    this.record('subscription.created');
    if (this.ready) this.record('wake.eligible');
  }

  state() {
    return {
      id: this.ref.id,
      agentId: this.agent.id,
      mediumId: this.source.medium.id,
      topic: this.source.topic,
      grantVersion: this.grantVersion,
      acked: this.acked,
      through: this.through,
      status: this.status,
      retries: this.retries,
    };
  }

  get ready() {
    return this.status === 'live' && this.acked !== this.through;
  }

  private record(kind: string) {
    this.sources.emit(kind, { subject: this.ref, actorId: this.agent.id, data: this.state() });
  }

  cancel() {
    if (this.status === 'cancelled') return;
    this.status = 'cancelled';
    this.proof = undefined;
    this.record('subscription.cancelled');
  }

  // Cancellation is irreversible, including if the same permissions are later re-granted.
  current() {
    if (this.status === 'cancelled') return false;
    if (this.sources.version(this.agent, this.source) === this.grantVersion) return true;
    this.cancel();
    return false;
  }

  refresh() {
    if (this.status !== 'live' || !this.current()) return;
    const pending = this.ready;
    try {
      this.through = this.sources.position(this.source, this.acked).through;
    } catch (error) {
      if ((error as CommandFailure)?.code !== 'GAP') throw error;
      this.status = 'gap';
      this.proof = undefined;
      this.record('subscription.gap');
      return;
    }
    if (!pending && this.ready) this.record('wake.eligible');
  }

  window(): Wake {
    return { subscription: this.ref, source: this.source, after: this.acked, through: this.through };
  }

  read(x: Activation, issued: Wake, offered: Wake, limit: number): Page {
    if (
      !this.current() ||
      !same(this.ref, offered?.subscription) ||
      !same(this.source.medium, offered?.source?.medium) ||
      this.source.topic !== offered.source.topic ||
      issued.after !== offered.after ||
      issued.through !== offered.through
    )
      reject('DENIED');
    if (this.status !== 'live') reject('GAP');
    if (!Number.isSafeInteger(limit) || limit < 1) reject('INVALID');
    const page = this.sources.page(this.source, this.acked, issued.through, limit);
    // At most one live page per subscription. Re-reading the same range keeps its token.
    const prev = this.proof;
    if (!prev || !same(prev.activation, x) || prev.from !== this.acked || prev.to !== page.through) {
      this.proof = { activation: x, from: this.acked, to: page.through, token: randomUUID() };
    }
    this.sources.emit('medium.read', {
      subject: this.source.medium,
      actorId: this.agent.id,
      data: {
        topic: this.source.topic,
        subscriptionId: this.ref.id,
        activationId: x.id,
        changeIds: page.items.map(item => item.id),
        through: page.through,
      },
    });
    return { ...page, proof: this.proof!.token };
  }

  ack(x: Activation, sub: Sub, token: string) {
    const proof = this.proof;
    if (
      !proof ||
      !same(this.ref, sub) ||
      !same(x, proof.activation) ||
      token !== proof.token ||
      !this.current() ||
      this.status !== 'live'
    )
      reject('DENIED');
    if (this.acked === proof.to) return;
    if (this.acked !== proof.from) reject('CONFLICT');
    this.acked = proof.to;
    this.retries = 0;
    this.record('subscription.acked');
  }

  settled(wake: Wake, maxRedeliveries: number) {
    this.proof = undefined;
    if (!this.ready || this.acked !== wake.after) return;
    if (this.retries < maxRedeliveries) {
      this.retries++;
      this.record('wake.eligible');
    } else {
      this.status = 'blocked';
      this.record('subscription.blocked');
    }
  }
}
