import type { Agent, Binding, Delegation, Grant, Medium, Topic } from '../../contracts/sdk.js';
import type { Profile } from '../../run/options.js';
import { check, identifier, same } from '../supervisor/commands.js';

interface Access extends Binding {
  manager?: string;
  agent: Agent;
  medium: Medium;
}
export interface Rule extends Delegation {
  count: number;
}

function contains(scope: readonly Grant[], grant: Grant) {
  return grant.ops.every(op => scope.some(g => g.topic === grant.topic && g.ops.includes(op)));
}

/** All mutations are synchronous with the authority check. No lock is held over external I/O. */
export class Bindings {
  private readonly rights = new Map<string, Access>();
  private readonly rules = new Map<string, Rule>();
  private readonly parents = new Map<string, Rule>();
  private readonly retired = new Set<string>();

  private readonly hooks: {
    profile: (a: Agent) => Profile;
    medium: (m: Medium) => string;
    supports: (m: Medium, topic: string, op: string) => boolean;
    changed: (entry: Access) => void;
  };
  constructor(hooks: Bindings['hooks']) {
    this.hooks = hooks;
  }

  private validate(grants: readonly Grant[], medium: Medium, profile: Profile) {
    const name = this.hooks.medium(medium);
    check(Array.isArray(grants), 'INVALID');
    for (const g of grants) {
      identifier(g.topic);
      check(Array.isArray(g.ops) && g.ops.length, 'INVALID');
      for (const op of g.ops) {
        identifier(op);
        check(this.hooks.supports(medium, g.topic, op));
      }
      if (profile.ceiling) check(Object.hasOwn(profile.ceiling, name) && contains(profile.ceiling[name], g));
    }
  }

  grant(a: Agent, m: Medium, grants: readonly Grant[], ifVersion: number, manager?: string): Binding {
    this.validate(grants, m, this.hooks.profile(a));
    const key = a.id + '/' + m.id;
    const prior = this.rights.get(key);
    if (manager && prior) check(prior.manager === manager);
    check((prior?.version ?? 0) === ifVersion, 'CONFLICT');
    const entry = {
      agent: structuredClone(a),
      medium: structuredClone(m),
      manager,
      version: ifVersion + 1,
      effective: structuredClone(grants),
    };
    this.rights.set(key, entry);
    this.hooks.changed(entry);
    // Invalidate all grants derived from authority no longer held. Old subscriptions
    // are never resurrected merely by granting the same operations again.
    this.cascade(a, m);
    return { version: entry.version, effective: structuredClone(grants) };
  }

  private cascade(a: Agent, m?: Medium) {
    for (const entry of this.rights.values()) {
      const rule = this.parents.get(entry.agent.id);
      if (entry.manager !== a.id || !rule || !entry.effective.length || (m && !same(m, entry.medium))) continue;
      if (
        !this.retired.has(a.id) &&
        entry.effective.every(g => contains(this.get(a, entry.medium)?.effective ?? [], g))
      )
        continue;
      entry.version++;
      entry.effective = [];
      this.hooks.changed(entry);
    }
  }

  checkpoint() {
    return structuredClone([...this.rights.values()]);
  }

  restore(entries: readonly Access[]) {
    for (const entry of entries) {
      check(!entry.manager && entry.version > 0, 'CONFLICT');
      this.validate(entry.effective, entry.medium, this.hooks.profile(entry.agent));
      this.rights.set(entry.agent.id + '/' + entry.medium.id, structuredClone(entry));
      this.hooks.changed(entry);
    }
  }

  retireMedium(m: Medium) {
    for (const entry of this.rights.values())
      if (same(entry.medium, m) && entry.effective.length) {
        entry.version++;
        entry.effective = [];
        this.hooks.changed(entry);
      }
  }

  retire(a: Agent) {
    this.retired.add(a.id);
    this.cascade(a);
    for (const entry of this.rights.values())
      if (entry.agent.id === a.id && entry.effective.length) {
        entry.version++;
        entry.effective = [];
        this.hooks.changed(entry);
      }
  }

  get(a: Agent, m: Medium) {
    const entry = this.rights.get(a.id + '/' + m.id);
    return entry && same(entry.agent, a) && same(entry.medium, m) ? entry : undefined;
  }

  allowed(a: Agent, source: Topic, ...ops: string[]) {
    const entry = this.get(a, source.medium);
    return entry && contains(entry.effective, { topic: source.topic, ops }) ? entry.version : undefined;
  }

  list(a: Agent) {
    return Array.from(this.rights.values())
      .filter(r => same(r.agent, a) && r.effective.length)
      .map(r => ({ medium: r.medium, name: this.hooks.medium(r.medium), grants: structuredClone(r.effective) }));
  }

  delegate(spec: Delegation, profile: Profile) {
    identifier(spec.name);
    this.hooks.profile(spec.issuer);
    check(!this.rules.has(spec.name), 'CONFLICT');
    check(profile.delegable && !this.parents.has(spec.issuer.id));
    check(Number.isSafeInteger(spec.maxChildren) && spec.maxChildren > 0, 'INVALID');
    const seen = new Set<string>();
    for (const preset of spec.childGrants) {
      identifier(preset.name);
      check(!seen.has(preset.name), 'CONFLICT');
      seen.add(preset.name);
      this.validate(preset.grants, preset.medium, profile);
      for (const grant of preset.grants) check(contains(this.get(spec.issuer, preset.medium)?.effective ?? [], grant));
    }
    this.rules.set(spec.name, { ...structuredClone(spec), count: 0 });
  }

  rule(caller: Agent, name: string) {
    const rule = this.rules.get(name);
    check(rule && same(rule.issuer, caller) && !this.retired.has(caller.id));
    return rule;
  }

  reserve(child: Agent, rule: Rule) {
    check(rule.count < rule.maxChildren, 'FULL');
    rule.count++;
    this.parents.set(child.id, rule);
  }

  undoReservation(child: Agent) {
    const rule = this.parents.get(child.id);
    if (rule && this.parents.delete(child.id)) rule.count--;
  }

  child(caller: Agent, name: string, child: Agent) {
    const rule = this.rule(caller, name);
    check(this.parents.get(child.id) === rule);
    this.hooks.profile(child);
    return rule;
  }

  bindChild(caller: Agent, name: string, child: Agent, preset: string, version: number) {
    const rule = this.child(caller, name, child);
    const option = rule.childGrants.find(g => g.name === preset);
    check(option);
    for (const grant of option.grants) check(contains(this.get(caller, option.medium)?.effective ?? [], grant));
    return this.grant(child, option.medium, option.grants, version, caller.id);
  }

  canStart(caller: Agent, name: string, child: Agent) {
    child = structuredClone(child);
    const rule = this.child(caller, name, child);
    const delegated = Array.from(this.rights.values()).filter(
      r => same(r.agent, child) && r.manager === caller.id && r.effective.length,
    );
    check(rule.allowInitialStart === true && delegated.length);
    const snapshot = delegated.map(r => ({ medium: r.medium, version: r.version }));
    return () => !this.retired.has(caller.id) && snapshot.every(s => this.get(child, s.medium)?.version === s.version);
  }

  canRun(child: Agent) {
    const parent = this.parents.get(child.id);
    if (!parent) return true;
    return Array.from(this.rights.values()).some(
      r => r.agent.id === child.id && r.effective.length && (!r.manager || !this.retired.has(parent.issuer.id)),
    );
  }
}
