import { Inputs } from './inputs.js';
import type { InputOptions } from '../../contracts/policy.js';
import type { ActivationStatus } from '../../build/activations.js';
import { randomUUID } from 'node:crypto';
import type {
  Controller,
  Setup,
  Controls,
  Json,
  Medium,
  Agent,
  Activation,
  AgentPort,
  Report,
  SafetyEnvelope,
} from '../../contracts/sdk.js';
import type { Executor, ManagedDefinition, AttachedMedium } from '../../contracts/ports.js';
import {
  projections,
  type ControlEvent,
  type Member,
  type MemberSpec,
  type Policy,
  type Turn,
  type Swarm,
} from '../../contracts/policy.js';
import type { Access, MediumDescriptor } from '../../build/medium.js';
import { commandCode } from '../../contracts/commands.js';
import { check, failure, identifier, same } from './commands.js';

const request = () => ({ requestId: randomUUID() });
interface Hooks {
  managed: Record<string, ManagedDefinition>;
  attached: Record<string, () => AttachedMedium>;
  limits: SafetyEnvelope;
  signal: AbortSignal;
  current(a: Agent): boolean;
  inBudget(): boolean;
  idle(a: Agent): boolean;
  executor(a: Agent): Executor;
  fail(code: 'UNKNOWN' | 'FULL'): void;
}

/** One registration on the existing Host. The Scheduler owns runnable work.
 * This inbox serializes only the policy's callbacks, independently of Recorder retention. */
export class PolicyRun {
  readonly #members = new Map<string, Member>();
  readonly #access = new Map<string, readonly Access[]>();
  readonly #mounts = new Map<string, { descriptor: MediumDescriptor; mounted: Promise<Medium> }>();
  readonly #initial = new Map<string, Turn>();
  readonly #queue: ControlEvent[] = [];
  readonly #starting = new Set<string>();
  problem?: Report['problem'];
  #wake?: () => void;
  #open = false;
  readonly inputs = new Inputs();
  readonly #sources = new Map<string, string>();
  #lastTime = 0;
  #tick?: PromiseWithResolvers<void>;
  #activeTick?: PromiseWithResolvers<void>;
  #timer?: ReturnType<typeof setInterval>;
  private now() {
    const at = this.policy.now?.() ?? Date.now();
    check(Number.isFinite(at), 'INVALID');
    return (this.#lastTime = Math.max(this.#lastTime, at));
  }
  private enqueue(event: ControlEvent) {
    if (this.#queue.length >= this.hooks.limits.maxActivations * 2 + this.#sources.size + 1) {
      this.hooks.fail('FULL');
      return;
    }
    this.#queue.push(event);
    this.#wake?.();
  }
  tick(): Promise<void> {
    check(this.policy.tickMs && this.#open && !this.hooks.signal.aborted && this.hooks.inBudget(), 'CLOSING');
    if (!this.#tick) {
      this.#tick = Promise.withResolvers<void>();
      this.enqueue({ kind: 'tick', at: this.now() });
    }
    return this.#tick.promise;
  }
  close(outcome: Report['outcome']) {
    clearInterval(this.#timer);
    // There is at most one executing tick and one coalesced successor.
    // Only a tick already executing can have completed the Run via finish().
    if (outcome === 'completed') this.#activeTick?.resolve();
    else this.#activeTick?.reject(failure('CLOSING'));
    this.#tick?.reject(failure('CLOSING'));
    this.#activeTick = this.#tick = undefined;
  }
  changed(medium: Medium) {
    const source = this.#sources.get(medium.id);
    if (
      !this.#open ||
      !source ||
      this.hooks.signal.aborted ||
      this.#queue.some((e) => e.kind === 'changed' && e.source === source)
    )
      return;
    this.enqueue({ kind: 'changed', at: this.now(), source });
  }
  private idle(member: Member) {
    this.checkMember(member);
    return !this.inputs.busy(member) && this.hooks.idle(member);
  }

  constructor(
    private readonly policy: Policy,
    private readonly hooks: Hooks,
  ) {}

  get fixed() {
    return this.policy.until === 'initial-turns';
  }

  project(agent: Agent, port: AgentPort) {
    const access = this.#access.get(agent.id);
    if (access)
      projections.set(
        port,
        access.flatMap((item) => item.tools),
      );
  }

  transition(
    state: ActivationStatus['state'],
    agent: Agent,
    ref: Activation,
    dispatch: ActivationStatus['dispatch'],
  ) {
    if (!this.#open || this.hooks.signal.aborted || (!this.policy.onEvent && !this.fixed)) return;
    const member = this.#members.get(agent.id);
    if (!member || !same(member, agent) || state === 'dispatched' || state === 'queued') return;
    if (state === 'unknown' || (state === 'settled' && dispatch !== 'accepted')) {
      // Uncertainty must also terminate a policy whose callback is blocked.
      this.hooks.fail('UNKNOWN');
      return;
    }
    const initial = this.#initial.get(agent.id);
    const turn = initial && same(initial, ref) ? initial : Object.freeze({ ...ref, initial: false });
    const kind = state === 'failed' && dispatch === 'rejected' ? 'refused' : state;
    this.enqueue({ kind, at: this.now(), agent: member, turn });
  }

  private mount(s: Controls, descriptor: MediumDescriptor) {
    const { name, managed } = descriptor;
    const entry = this.#mounts.get(name);
    if (entry) {
      check(entry.descriptor === descriptor, 'CONFLICT');
      return entry.mounted;
    }
    check('mount' in s && !this.#open, 'UNSUPPORTED');
    // A trusted deployment may supply instrumentation around the same routes.
    if (!managed) {
      if (descriptor.connect) {
        check(!Object.hasOwn(this.hooks.attached, descriptor.attached!), 'CONFLICT');
        this.hooks.attached[descriptor.attached!] = descriptor.connect;
      }
      const mounted = (s as Setup).mount(
        name,
        { adapter: descriptor.attached!, ownership: 'attached', config: {} },
        request(),
      );
      this.#mounts.set(name, { descriptor, mounted });
      return mounted;
    }
    const adapters = this.hooks.managed;
    if (Object.hasOwn(adapters, name)) check(adapters[name].manifest === managed.manifest, 'CONFLICT');
    else adapters[name] = managed;
    const mounted = (s as Setup).mount(name, { adapter: name, ownership: 'owned', config: {} }, request());
    this.#mounts.set(name, { descriptor, mounted });
    return mounted;
  }

  private checkMember(member: Member) {
    check(member?.kind === 'agent' && same(this.#members.get(member.id)!, member));
  }

  private assembly(s: Controls) {
    const input = async (member: Member, value: Json, options: InputOptions = {}): Promise<Turn | null> => {
      check(!options.delivery || this.fixed || this.policy.onEvent, 'UNSUPPORTED');
      check(value !== undefined, 'INVALID');
      this.checkMember(member);
      const initial = 'mount' in s;
      check(!this.hooks.signal.aborted && this.hooks.inBudget() && initial !== this.#open, 'CLOSING');
      check(this.hooks.current(member), 'DENIED');
      check(
        !this.fixed || (initial && !this.#initial.has(member.id) && !this.#starting.has(member.id)),
        'CONFLICT',
      );
      if (this.fixed) this.#starting.add(member.id);
      try {
        const turn = await this.inputs.enqueue(s, member, value, initial, options, () => this.idle(member));
        if (initial && turn) this.#initial.set(member.id, turn);
        return turn;
      } finally {
        this.#starting.delete(member.id);
      }
    };
    const spawn = async (spec: MemberSpec & { count?: number }) => {
      check(!this.fixed || !this.#open, 'CONFLICT');
      identifier(spec.name);
      const batch = Object.hasOwn(spec, 'count');
      const count = batch ? spec.count! : 1;
      check(Number.isSafeInteger(count) && count > 0, 'INVALID');
      check(count <= this.hooks.limits.maxMembers, 'FULL');
      const use = [...(spec.use ?? [])];
      const names = use.flatMap((a) => a.tools.map((t) => t.name));
      check(
        new Set(names).size === names.length &&
          new Set(use.map((a) => a.descriptor.name)).size === use.length,
        'CONFLICT',
      );
      check(names.length <= 128, 'FULL');
      const members: Member[] = [];
      let stage: 'spawn' | 'tools' | 'mount' | 'bind' | 'input' = 'spawn',
        memberName = spec.name,
        mediumName: string | undefined;
      try {
        for (let i = 0; i < count; i++) {
          const name = batch ? spec.name + '-' + i : spec.name;
          stage = 'spawn';
          memberName = name;
          mediumName = undefined;
          const agent = await s.spawn(
            {
              name,
              profile: spec.profile,
              ...(spec.workspace !== undefined ? { workspace: spec.workspace } : {}),
            },
            request(),
          );
          const member = Object.freeze({ ...agent, name });
          members.push(member);
          this.#members.set(agent.id, member);
          stage = 'tools';
          this.hooks.executor(agent).validateTools?.(use.flatMap((a) => a.tools));
          this.#access.set(agent.id, use);
          for (const access of use) {
            stage = 'mount';
            mediumName = access.descriptor.name;
            const medium = await this.mount(s, access.descriptor);
            stage = 'bind';
            await s.bind(member, medium, access.grants, {
              ...request(),
              ifVersion: 0,
            });
          }
        }
        stage = 'input';
        mediumName = undefined;
        if (Object.hasOwn(spec, 'prompt'))
          for (const member of members) {
            memberName = member.name;
            await input(member, spec.prompt!);
          }
        return batch ? Object.freeze(members) : members[0];
      } catch (error) {
        const tool =
          stage === 'tools' ? names.find((name) => name === (error as { tool?: unknown })?.tool) : undefined;
        if (!this.#open)
          this.problem ??= {
            stage,
            code: commandCode(error, 'INVALID'),
            member: memberName,
            ...(mediumName && { medium: mediumName }),
            ...(tool && {
              tool,
              hint: 'Check the profile tool name, destination and input schema.',
            }),
            operationId: (error as { operationId?: string })?.operationId,
          };
        // Setup failure is compensated by Host.close. A caught dynamic failure
        // must not leave the already prepared prefix running.
        if (this.#open) for (const member of members) await this.stop(s, member);
        throw error;
      }
    };
    return {
      delivery: (receipt: import('../../contracts/policy.js').DeliveryReceipt) => this.inputs.issue(receipt),
      spawn: spawn as Swarm['spawn'],
      input: input as Swarm['input'],
    };
  }

  private async stop(s: Controls, member: Member) {
    this.checkMember(member);
    const r = await s.stop(member, request());
    if (r.status !== 'confirmed' || r.execution !== 'stopped' || r.remaining.length) {
      this.problem = {
        stage: 'stop',
        code: 'UNKNOWN',
        member: member.name,
        operationId: r.operationId,
      };
      this.hooks.fail('UNKNOWN');
      throw failure('UNKNOWN', r.operationId);
    }
  }

  async setup(s: Setup) {
    await this.policy.setup(this.assembly(s));
    check(!this.hooks.signal.aborted && this.hooks.inBudget(), 'CLOSING');
    for (const descriptor of this.policy.changes ?? []) {
      const entry = this.#mounts.get(descriptor.name);
      check(entry?.descriptor === descriptor && !!(descriptor.managed || descriptor.watch), 'UNSUPPORTED');
      const medium = await entry.mounted;
      check(!this.hooks.signal.aborted && this.hooks.inBudget(), 'CLOSING');
      this.#sources.set(medium.id, descriptor.name);
      if (descriptor.watch) {
        let disconnect: (() => void) | undefined;
        let closed = false;
        const cleanup = () => {
          closed = true;
          if (!disconnect) return;
          const dispose = disconnect;
          disconnect = undefined;
          try {
            dispose();
          } catch {
            this.inputs.unresolved.add(medium.id);
          }
        };
        // Register before entering user code. A watch can synchronously close
        // the Run before returning its disposer.
        this.hooks.signal.addEventListener('abort', cleanup, { once: true });
        try {
          disconnect = descriptor.watch(() => this.changed(medium));
        } catch (error) {
          this.hooks.signal.removeEventListener('abort', cleanup);
          throw error;
        }
        if (closed || this.hooks.signal.aborted) cleanup();
        check(!this.hooks.signal.aborted && this.hooks.inBudget(), 'CLOSING');
      }
    }
    if (this.problem) throw failure(this.problem.code, this.problem.operationId);
    if (this.fixed)
      check(
        !this.#starting.size && this.#members.size > 0 && this.#members.size === this.#initial.size,
        'INVALID',
      );
  }

  open() {
    this.#open = true;
  }
  async controller(c: Controller) {
    const { signal } = c;
    const control: Swarm = {
      ...this.assembly(c),
      idle: (a) => this.idle(a),
      stop: (a) => this.stop(c, a),
      finish: (value) => {
        check(!this.fixed, 'CONFLICT');
        return c.finish(value, request());
      },
    };
    const wake = () => this.#wake?.();
    if (this.policy.tickMs)
      this.#timer = setInterval(() => {
        if (signal.aborted) return;
        try {
          void this.tick().catch(() => {
            if (!signal.aborted) this.hooks.fail('UNKNOWN');
          });
        } catch {
          this.hooks.fail('UNKNOWN');
        }
      }, this.policy.tickMs);
    signal.addEventListener('abort', wake, { once: true });
    try {
      await this.policy.onEvent?.(control, { kind: 'open', at: this.now() });
      while (!signal.aborted) {
        const first = this.#queue[0];
        const beforeTick =
          first?.kind === 'tick' ? this.#queue.findIndex((e) => 'turn' in e && e.at <= first.at) : -1;
        const event = beforeTick > 0 ? this.#queue.splice(beforeTick, 1)[0] : this.#queue.shift();
        if (!event) {
          await new Promise<void>((resolve) => {
            this.#wake = resolve;
          });
          this.#wake = undefined;
          continue;
        }
        if (!('turn' in event)) {
          const tick = event.kind === 'tick' ? this.#tick : undefined;
          if (tick) {
            this.#tick = undefined;
            this.#activeTick = tick;
          }
          try {
            await this.policy.onEvent?.(control, event);
            tick?.resolve();
          } catch (error) {
            tick?.reject(failure('UNAVAILABLE'));
            throw error;
          } finally {
            this.#activeTick = undefined;
          }
          continue;
        }
        await this.inputs.resolve(event);
        if (
          event.kind !== 'accepted' &&
          event.kind !== 'settled' &&
          (this.fixed || this.policy.failures !== 'handle')
        )
          throw failure('UNAVAILABLE');
        await this.policy.onEvent?.(control, event);
        if (this.fixed && event.kind === 'settled' && !signal.aborted) {
          check(event.turn.initial && this.#initial.delete(event.agent.id), 'CONFLICT');
          if (!this.#initial.size) await c.finish(this.policy.result?.() ?? null, request());
        }
      }
    } finally {
      signal.removeEventListener('abort', wake);
      clearInterval(this.#timer);
      wake();
      this.#queue.length = 0;
    }
  }
}
