import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash } from 'node:crypto';
import { RunClock, type Admission } from './control.js';
export type PlatformConfig = {
  gitea: string;
  mattermost: string;
  gitAuthorization: string;
  mmAuthorization: string;
  organization: string;
  gitTeam: number;
  mmTeam: string;
  channels: readonly string[];
};
export type Identity = {
  slot: string;
  generation: number;
  username: string;
  gitId: number;
  mmId: string;
  password: string;
  gitToken: string;
  gitTokenId: number;
  mmToken: string;
  admission?: Admission;
  retired?: boolean;
};
export class HttpFailure extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
  ) {
    super('Platform returned ' + status + ' for ' + path);
  }
}
export async function api<T>(
  base: string,
  path: string,
  method = 'GET',
  body?: unknown,
  authorization?: string,
): Promise<{ value: T; headers: Headers; status: number }> {
  const response = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    await response.text();
    throw new HttpFailure(response.status, path);
  }
  const text = await response.text();
  return { value: (text ? JSON.parse(text) : undefined) as T, headers: response.headers, status: response.status };
}
/** External account retirement is an application policy. The immutable public
 * repository and Board survive it; the replacement receives fresh credentials
 * and a different private session directory. */
export class IdentityDirectory {
  readonly #db: DatabaseSync;
  constructor(
    path: string,
    readonly config: PlatformConfig,
    public clock: RunClock,
  ) {
    this.#db = new DatabaseSync(path);
    this.#db.exec(
      'CREATE TABLE IF NOT EXISTS identities(slot TEXT PRIMARY KEY,body TEXT NOT NULL);CREATE TABLE IF NOT EXISTS rotations(slot TEXT NOT NULL,request TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(slot,request));CREATE TABLE IF NOT EXISTS retired(slot TEXT NOT NULL,username TEXT PRIMARY KEY,generation INTEGER NOT NULL);',
    );
  }
  begin(clock: RunClock) {
    if (Number(this.#db.prepare('SELECT COUNT(*)AS n FROM rotations').get()!.n))
      throw Error('Cannot restart an admitted run clock');
    this.clock = clock;
  }
  current(slot: string) {
    const row = this.#db.prepare('SELECT body FROM identities WHERE slot=?').get(slot);
    return row ? (JSON.parse(String(row.body)) as Identity) : undefined;
  }
  #save(identity: Identity) {
    this.#db
      .prepare('INSERT INTO identities VALUES(?,?)ON CONFLICT(slot)DO UPDATE SET body=excluded.body')
      .run(identity.slot, JSON.stringify(identity));
  }
  async provision(slot: string, generation = 1, admission?: Admission) {
    const username =
        generation === 1
          ? slot
          : slot.slice(0, 25) +
            '-s' +
            createHash('sha256')
              .update(admission?.request ?? String(generation))
              .digest('hex')
              .slice(0, 10),
      password = randomBytes(24).toString('hex'),
      c = this.config;
    const git = await api<{ id: number }>(
      c.gitea,
      '/api/v1/admin/users',
      'POST',
      { username, password, email: username + '@fidelity.local', must_change_password: false },
      c.gitAuthorization,
    );
    await api(
      c.gitea,
      '/api/v1/teams/' + c.gitTeam + '/members/' + username,
      'PUT',
      undefined,
      c.gitAuthorization,
    );
    const basic = 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
    const token = await api<{ id: number; sha1: string }>(
      c.gitea,
      '/api/v1/users/' + username + '/tokens',
      'POST',
      { name: 'swarm-session', scopes: ['write:repository', 'read:user', 'write:issue', 'read:organization'] },
      basic,
    );
    const mm = await api<{ id: string }>(
      c.mattermost,
      '/api/v4/users',
      'POST',
      { username, password, email: username + '@fidelity.local' },
      c.mmAuthorization,
    );
    await api(
      c.mattermost,
      '/api/v4/teams/' + c.mmTeam + '/members',
      'POST',
      { team_id: c.mmTeam, user_id: mm.value.id },
      c.mmAuthorization,
    );
    for (const channel of c.channels)
      await api(
        c.mattermost,
        '/api/v4/channels/' + channel + '/members',
        'POST',
        { user_id: mm.value.id },
        c.mmAuthorization,
      );
    const login = await api(c.mattermost, '/api/v4/users/login', 'POST', { login_id: username, password });
    const mmToken = login.headers.get('token');
    if (!mmToken) throw Error('Missing scoped Mattermost login token');
    const identity: Identity = {
      slot,
      generation,
      username,
      password,
      gitId: git.value.id,
      gitToken: token.value.sha1,
      gitTokenId: token.value.id,
      mmId: mm.value.id,
      mmToken,
      ...(admission ? { admission } : {}),
    };
    this.#save(identity);
    return identity;
  }
  async retire(identity: Identity) {
    const c = this.config,
      basic = 'Basic ' + Buffer.from(identity.username + ':' + identity.password).toString('base64');
    const tokens = await api<Array<{ id: number }>>(
      c.gitea,
      '/api/v1/users/' + identity.username + '/tokens',
      'GET',
      undefined,
      basic,
    );
    for (const token of tokens.value)
      await api(c.gitea, '/api/v1/users/' + identity.username + '/tokens/' + token.id, 'DELETE', undefined, basic);
    await api(
      c.gitea,
      '/api/v1/admin/users/' + identity.username,
      'PATCH',
      { source_id: 0, login_name: identity.username, active: false, prohibit_login: true, max_repo_creation: 0 },
      c.gitAuthorization,
    );
    await api(
      c.gitea,
      '/api/v1/orgs/' + c.organization + '/members/' + identity.username,
      'DELETE',
      undefined,
      c.gitAuthorization,
    );
    const teams = await api<Array<{ id: string }>>(
      c.mattermost,
      '/api/v4/users/' + identity.mmId + '/teams',
      'GET',
      undefined,
      c.mmAuthorization,
    );
    for (const team of teams.value)
      await api(
        c.mattermost,
        '/api/v4/teams/' + team.id + '/members/' + identity.mmId,
        'DELETE',
        undefined,
        c.mmAuthorization,
      );
    await api(c.mattermost, '/api/v4/users/' + identity.mmId, 'DELETE', undefined, c.mmAuthorization);
    this.#db
      .prepare('INSERT OR IGNORE INTO retired VALUES(?,?,?)')
      .run(identity.slot, identity.username, identity.generation);
    this.#save({ ...identity, retired: true });
  }
  async rotate(slot: string, request: string, now: number) {
    const prior = this.#db.prepare('SELECT body FROM rotations WHERE slot=? AND request=?').get(slot, request);
    if (prior) return JSON.parse(String(prior.body)) as Identity;
    const old = this.current(slot);
    if (!old) throw Error('Unknown slot');
    if (old.retired) return old;
    const admission = this.clock.admit(slot, request, now);
    let replacement: Identity;
    if (admission) {
      replacement = await this.provision(slot, old.generation + 1, admission);
      await this.retire(old);
      this.#save(replacement);
    } else {
      await this.retire(old);
      replacement = { ...old, retired: true };
    }
    this.#db.prepare('INSERT INTO rotations VALUES(?,?,?)').run(slot, request, JSON.stringify(replacement));
    return replacement;
  }
  async direct(from: Identity, to: Identity, text: string) {
    const c = this.config,
      authorization = 'Bearer ' + from.mmToken;
    const channel = await api<{ id: string }>(
      c.mattermost,
      '/api/v4/channels/direct',
      'POST',
      [from.mmId, to.mmId],
      authorization,
    );
    return (
      await api<{ id: string }>(
        c.mattermost,
        '/api/v4/posts',
        'POST',
        { channel_id: channel.value.id, message: text },
        authorization,
      )
    ).value;
  }
  close() {
    this.#db.close();
  }
}
