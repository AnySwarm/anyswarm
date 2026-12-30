import type { Allocation, Journal } from '../recovery/journal.js';
import { randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import type { Agent, Fact, RunRef, SafetyEnvelope, SpawnSpec } from '../../contracts/sdk.js';
import type { Lease } from '../../contracts/ports.js';
import type { Deployment } from './capacity.js';
import type { Profile } from '../../run/options.js';
import type { Rule, Bindings } from '../bindings/index.js';
import { check, failure, identifier, same } from './commands.js';
import { disjoint } from '../../environments/workspace.js';
import { Projects } from './projects.js';
import type { Workspace } from '../../environments/workspace.js';

type Member = {
  detach?: () => void;
  ref: Agent;
  profile: Profile;
  operationId: string;
  lease?: Lease;
  opening: boolean;
  allocationIssued: boolean;
  retiring: boolean;
  ready: boolean;
  stopped: boolean;
  released: boolean;
  entered: boolean;
  snapshot?: string;
  published?: string;
  cleanup?: Promise<boolean>;
  initialStart?: boolean;
};

function validLease(lease: Lease, a: Agent) {
  return (
    lease?.generation === a.generation &&
    [lease.provider, lease.deployment, lease.resourceKey].every(v => typeof v === 'string' && v.length > 0)
  );
}

type Hooks = {
  run: RunRef;
  options: Deployment;
  limits: SafetyEnvelope;
  signal: AbortSignal;
  journal?: Journal;
  emit: (kind: string, fields: Partial<Fact>) => void;
  bindings: Bindings;
  allocation: (a: Agent, operation: string, lease?: Lease, released?: boolean) => void;
  stopped: (a: Agent) => void;
  unknown: (a: Agent) => void;
};

export class Resources {
  readonly projects = new Projects();
  readonly members = new Map<string, Member>();
  private readonly names = new Set<string>();
  private readonly hooks: Hooks;
  constructor(hooks: Hooks) {
    this.hooks = hooks;
  }

  profile(name: string) {
    identifier(name);
    const { profiles } = this.hooks.options;
    check(Object.hasOwn(profiles, name), 'UNSUPPORTED');
    return profiles[name];
  }

  current(a: Agent) {
    const member = this.members.get(a.id);
    return !!(member && same(member.ref, a) && member.ready && !member.retiring);
  }

  get(a: Agent) {
    check(this.current(a));
    return this.members.get(a.id)!;
  }

  async spawn(
    spec: SpawnSpec, operationId: string, guard: () => void, delegation?: { rule: Rule; signal: AbortSignal },
  ): Promise<Agent> {
    const { run, limits, emit, bindings } = this.hooks;
    const rule = delegation?.rule;
    const signal = delegation ? AbortSignal.any([this.hooks.signal, delegation.signal]) : this.hooks.signal;
    const base = this.profile(spec.profile);
    let profile = base;
    let project: Workspace | undefined;
    if (spec.workspace !== undefined) {
      identifier(spec.workspace);
      check(!this.hooks.journal, 'UNSUPPORTED');
      check(base.workspaces && Object.hasOwn(base.workspaces, spec.workspace), 'DENIED');
      const selected = base.workspaces[spec.workspace];
      if ('provider' in selected) {
        profile = { ...base, provider: selected.provider, executor: selected.executor };
      } else {
        check(base.provider.allocateInWorkspace && !base.artifacts, 'UNSUPPORTED');
        project = selected;
        if (this.hooks.options.directory) disjoint(this.hooks.options.directory, project.directory);
      }
    }
    const required = [...(spec.requires ?? []), ...(profile.requires ?? [])];
    identifier(spec.name);
    check(!this.names.has(spec.name), 'CONFLICT');
    check(
      required.every(k => k === 'boundedStop' || profile.provider.capabilities.includes(k)),
      'UNSUPPORTED',
    );
    check([...this.members.values()].filter(m => !m.released).length < limits.maxMembers, 'FULL');
    const ref: Agent = Object.freeze({ kind: 'agent', id: randomUUID(), run: run.id, generation: 1 });
    if (rule) bindings.reserve(ref, rule);
    this.hooks.journal?.reserve(ref, spec, operationId, profile);
    try {
      this.hooks.allocation(ref, operationId);
    } catch {
      bindings.undoReservation(ref);
      throw failure('UNAVAILABLE', operationId);
    }
    const member: Member = {
      ref,
      profile,
      operationId,
      opening: true,
      allocationIssued: false,
      retiring: false,
      ready: false,
      stopped: false,
      released: false,
      entered: false,
    };

    this.names.add(spec.name);
    this.members.set(ref.id, member);
    const fields = { subject: ref, operationId, actorId: rule?.issuer.id };
    if (rule) emit('delegation.used', fields);
    emit('allocation.requested', fields);
    let leave: (() => void) | undefined;
    try {
      if (project) member.detach = this.projects.attach(project, ref, operationId);
      leave = await this.hooks.options.preparing.acquire(signal);
      guard();
      check(!member.retiring, 'CLOSING');
      member.allocationIssued = true;
      const request = { requestId: operationId };
      const lease = project
        ? await profile.provider.allocateInWorkspace!(ref, request, signal, project)
        : await profile.provider.allocate(ref, request, signal);
      check(validLease(lease, ref), 'UNKNOWN');
      member.lease = Object.freeze({ ...lease });
      this.hooks.allocation(ref, operationId, member.lease);
      this.hooks.journal?.allocated(ref, member.lease);
      guard();
      check(!member.retiring, 'CLOSING');
      member.entered = true;
      const session = await profile.executor.open(ref, member.lease);
      guard();
      check(!member.retiring, 'CLOSING');
      check(
        required.every(k =>
          k === 'boundedStop' ? session.capabilities.includes(k) : profile.provider.capabilities.includes(k),
        ),
        'UNSUPPORTED',
      );
      member.ready = true;
      emit('agent.ready', { ...fields, data: { capabilities: required } });
      return ref;
    } catch (error) {
      member.retiring = true;
      if (member.allocationIssued && !member.lease) throw failure('UNKNOWN', operationId);
      throw error;
    } finally {
      leave?.();
      member.opening = false;
      if (!member.ready) void this.release(member);
    }
  }

  // Install all previous allocations before reopening any executor. An interrupted
  // or failed open still leaves the complete ownership inventory for cleanup.
  register(rows: Allocation[]) {
    for (const row of rows) {
      const { ref, spec, operationId, lease } = row;
      const profile = this.profile(spec.profile);
      this.names.add(spec.name);
      this.members.set(ref.id, {
        ref: Object.freeze(ref),
        profile,
        operationId,
        lease,
        opening: false,
        allocationIssued: true,
        retiring: false,
        ready: false,
        stopped: false,
        released: false,
        entered: false,
      });
    }
  }

  async reopen(rows: Allocation[], guard: () => void) {
    for (const row of rows) {
      guard();
      const { ref, spec, operationId } = row;
      const m = this.members.get(ref.id)!;
      m.opening = true;
      let leave: (() => void) | undefined;
      try {
        leave = await this.hooks.options.preparing.acquire(this.hooks.signal);
        guard();
        if (row.local) m.lease = await m.profile.provider.allocate(ref, { requestId: operationId }, this.hooks.signal);
        check(m.lease && validLease(m.lease, ref), 'UNKNOWN');
        guard();
        m.entered = true;
        const session = await m.profile.executor.open(ref, m.lease);
        guard();
        const required = [...(spec.requires ?? []), ...(m.profile.requires ?? [])];
        check(
          required.every(k =>
            k === 'boundedStop' ? session.capabilities.includes(k) : m.profile.provider.capabilities.includes(k),
          ),
          'UNSUPPORTED',
        );
        m.ready = true;
        this.hooks.emit('agent.ready', { subject: ref, operationId });
      } finally {
        leave?.();
        m.opening = false;
        if (m.retiring) void this.release(m);
      }
    }
  }

  // A stop request during allocation only fences admission. The returning lease
  // still belongs to this Run, even if its request timed out or the parent left.
  retire(m: Member) {
    if (m.retiring) return;
    m.retiring = true;
    this.hooks.bindings.retire(m.ref);
  }

  release(m: Member): Promise<boolean> {
    this.retire(m);
    if (m.released) return Promise.resolve(true);
    if (m.opening) return Promise.resolve(false);
    if (m.cleanup) return m.cleanup;
    m.cleanup = this.cleanup(m)
      .catch(() => false)
      .then(done => {
        if (!done) {
          if (!m.stopped) this.hooks.unknown(m.ref);
          this.hooks.emit('resource.pending', { subject: m.ref, operationId: m.operationId });
        }
        return done;
      })
      .finally(() => {
        m.cleanup = undefined;
      });
    return m.cleanup;
  }

  private async cleanup(m: Member) {
    const { ref, profile, operationId } = m;
    const { emit, bindings, options } = this.hooks;
    const fields = { subject: ref, operationId };
    const request = (action: string) => ({ requestId: action + '-' + operationId });
    if (!m.lease) {
      // A cancelled waiter only reserved a slot. A call that reached the
      // provider, even if it threw, still needs an authoritative lookup.
      const found = m.allocationIssued
        ? await options.cleaning.run(() => profile.provider.find(ref, { requestId: operationId }))
        : [];
      if (found === 'unknown' || found.length > 1) return false;
      if (!found.length) {
        this.hooks.allocation(ref, operationId, undefined, true);
        bindings.undoReservation(ref);
        this.hooks.journal?.markReleased(ref);
        m.detach?.();
        m.stopped = m.released = true;
        emit('resource.released', fields);
        return true;
      }
      if (!validLease(found[0], ref)) return false;
      m.lease = Object.freeze({ ...found[0] });
      this.hooks.allocation(ref, operationId, m.lease);
    }
    if (!m.stopped) {
      if (m.entered) {
        // A blocked publication or lease release must not delay stopping another writer.
        const status = await options.stopping.run(async () => {
          // Allow a terminal commit to return to the executor before asking for stop.
          await setImmediate();
          return profile.executor.stop(ref, request('stop'));
        });
        if (status !== 'stopped') return false;
      }
      m.stopped = true;
      this.hooks.stopped(ref);
      emit('agent.stopped', fields);
    }
    const lease = m.lease;
    return options.cleaning.run(async () => {
      if (profile.artifacts && m.ready && !m.published) {
        if (!m.snapshot) {
          const frozen = await profile.artifacts.freeze(lease, request('freeze'));
          if (frozen === 'unknown') return false;
          m.snapshot = frozen.snapshotId;
        }
        const out = await profile.artifacts.publish(m.snapshot, request('publish'));
        if (out === 'unknown' || !out.ref || !out.digest) return false;
        m.published = out.ref;
        emit('artifact.published', { ...fields, data: { digest: out.digest } });
      }
      if ((await profile.provider.release(lease, request('release'))) !== 'released') return false;
      this.hooks.allocation(ref, operationId, lease, true);
      this.hooks.journal?.markReleased(ref);
      m.detach?.();
      m.released = true;
      emit('resource.released', fields);
      return true;
    });
  }
}
