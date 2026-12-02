import { execFileSync } from 'node:child_process';
import { defaults, PersonalConfigurationError, type PersonalSettings } from './config.js';
import { digest, type Delivery, type Entry, type Inbox } from './inbox.js';

const ownerName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const repositoryName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const markerPrefix = '<!-- anys-super:';
const routePrefix = /^\/super\s+/i;
const sha = /^[a-f0-9]{40}$/;

export function safePath(path: string) {
  return path.length <= 180 && path.split('/').every(part => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(part));
}
export function githubToken() {
  const configured = process.env.ANYSWARM_SUPER_GITHUB_TOKEN || process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (configured) return configured;
  try {
    const token = execFileSync('gh', ['auth', 'token', '--hostname', 'github.com'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000,
    }).trim();
    if (token) return token;
  } catch { /* Refuse an unavailable gh credential below. */ }
  throw new PersonalConfigurationError('PERSONAL_GITHUB_CREDENTIAL_MISSING',
    'Set ANYSWARM_SUPER_GITHUB_TOKEN or run gh auth login --hostname github.com.');
}
export class GitHubApiError extends Error {
  constructor(readonly status: number, readonly permission: string | null, readonly permissionDenied = false) {
    super(`GitHub returned HTTP ${status}${permission ? ` (endpoint permissions: ${permission})` : ''}`);
  }
}
type Comment = { id: number; issue_url: string; html_url: string; body: string; created_at: string; updated_at: string;
  user: { login: string; type: string } | null };
type Pull = { number: number; html_url: string; body: string | null };
type Ref = { object: { sha: string } };
type Commit = { commit: { message: string } };
type Repo = { full_name: string; default_branch: string; permissions?: { push?: boolean } };
const encode = encodeURIComponent;

export class GitHub {
  readonly #base: string;
  readonly #owner: string;
  #lastPullRead = 0;
  constructor(readonly repository: string, private readonly token: string) {
    if (!repositoryName.test(repository)) throw new Error('Use an owner/repository GitHub name.');
    this.#base = '/repos/' + repository;
    this.#owner = repository.split('/')[0]!;
  }

  private async request<T>(path: string, signal: AbortSignal, body?: unknown): Promise<{ data: T; next: string | null }> {
    const url = new URL(path, 'https://api.github.com');
    if (url.origin !== 'https://api.github.com') throw new Error('Unexpected GitHub pagination host');
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      redirect: 'error',
      headers: { authorization: `Bearer ${this.token}`, accept: 'application/vnd.github+json',
        'content-type': 'application/json', 'user-agent': 'anyswarm-personal' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new GitHubApiError(response.status, response.headers.get('x-accepted-github-permissions'),
        response.status === 401 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') !== '0'
          && !response.headers.has('retry-after')));
    }
    const next = response.headers.get('link')?.match(/<([^>]+)>; rel="next"/)?.[1] ?? null;
    return { data: await response.json() as T, next };
  }
  private async get<T>(path: string, signal: AbortSignal, body?: unknown) {
    return (await this.request<T>(path, signal, body)).data;
  }
  private async list<T>(path: string, signal: AbortSignal) {
    const items: T[] = [];
    let cursor: string | null = path;
    for (let page = 0; cursor && page < 20; page++) {
      const { data, next }: { data: T[]; next: string | null } = await this.request(cursor, signal);
      items.push(...data);
      cursor = next;
    }
    if (cursor) throw new Error('GitHub returned more than 20 pages; narrow the source scope.');
    return items;
  }
  private async optional<T>(path: string, signal: AbortSignal): Promise<T | undefined> {
    try { return await this.get<T>(path, signal); }
    catch (error) {
      if (error instanceof GitHubApiError && error.status === 404) return;
      throw error;
    }
  }
  async inspect(signal: AbortSignal) {
    const [account, repo] = await Promise.all([
      this.get<{ login: string }>('/user', signal), this.get<Repo>(this.#base, signal),
      this.get<Comment[]>(this.#base + '/issues/comments?per_page=1', signal),
    ]);
    if (!ownerName.test(account.login)) throw new Error('GitHub did not return a usable account.');
    return { account: account.login, repo };
  }
  private admitComments(comments: readonly Comment[], settings: PersonalSettings, inbox: Inbox, pull?: number) {
    for (const comment of comments) {
      if (Date.parse(comment.created_at) < Date.parse(settings.since) || !comment.user ||
          !settings.users.includes(comment.user.login.toLowerCase()) || comment.user.type !== 'User' ||
          comment.body.includes(markerPrefix)) continue;
      const match = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(comment.issue_url);
      if (!match || match[1]!.toLowerCase() !== settings.repository.toLowerCase()) continue;
      const thread = Number(match[2]);
      const kind = new URL(comment.html_url).pathname.includes('/pull/') ? 'pull' : 'issue';
      const existing = inbox.topic(thread, kind);
      if (pull !== undefined && (kind !== 'pull' || thread !== pull)) continue;
      if (pull === undefined && kind === 'pull' && existing?.readPullFeedback) continue;
      if (!existing && (kind === 'pull' || !routePrefix.test(comment.body))) continue;
      const text = comment.body.replace(routePrefix, '').trim();
      if (!text || Buffer.byteLength(text) > 16_384) continue;
      const admission = inbox.accept({ id: 'github:' + comment.id, thread, kind, author: comment.user.login, text });
      if (admission.state === 'capacity') throw new Error('Personal inbox is full; pending work must finish before advancing the source cursor.');
    }
  }
  async poll(settings: PersonalSettings, inbox: Inbox, signal: AbortSignal) {
    let readError: unknown;
    for (const pull of inbox.unreadPulls(this.#lastPullRead)) {
      signal.throwIfAborted();
      this.#lastPullRead = pull;
      try {
        const comments = await this.list<Comment>(this.#base + `/issues/${pull}/comments?per_page=100&since=` + encode(settings.since), signal);
        this.admitComments(comments, settings, inbox, pull);
        inbox.finishPullRead(pull);
      } catch (error) { readError ??= error; }
    }
    const mark = inbox.get<string>('githubCursor') ?? settings.since;
    const overlap = new Date(Date.parse(mark) - 2000).toISOString();
    const comments = await this.list<Comment>(this.#base + '/issues/comments?per_page=100&sort=updated&direction=asc&since=' + encode(overlap), signal);
    this.admitComments(comments, settings, inbox);
    let cursor = mark;
    for (const comment of comments) if (comment.updated_at > cursor) cursor = comment.updated_at;
    inbox.put('githubCursor', cursor);
    if (readError) throw readError;
    return new Date().toISOString();
  }
  async issue(number: number, signal: AbortSignal) {
    if (!Number.isSafeInteger(number) || number < 1) return false;
    const issue = await this.optional<{ number: number; pull_request?: unknown }>(this.#base + '/issues/' + number, signal);
    return issue?.number === number && !issue.pull_request;
  }
  async head(signal: AbortSignal) {
    const repo = await this.get<Repo>(this.#base, signal);
    const ref = await this.get<Ref>(this.#base + '/git/ref/heads/' + encode(repo.default_branch), signal);
    return { name: repo.default_branch, sha: ref.object.sha };
  }
  async file(path: string, revision: string, signal: AbortSignal) {
    if (!safePath(path) || !sha.test(revision)) throw new Error('Invalid approved file identity');
    const commit = await this.get<{ tree: { sha: string } }>(this.#base + '/git/commits/' + revision, signal);
    let current = commit.tree.sha;
    const parts = path.split('/');
    for (const [index, name] of parts.entries()) {
      const tree = await this.get<{ tree: { type: string; path: string; mode: string; sha: string; size?: number }[] }>(
        this.#base + '/git/trees/' + current, signal);
      const node = tree.tree.find(item => item.path === name);
      const last = index === parts.length - 1;
      if (!node || (last ? node.type !== 'blob' || node.mode !== '100644' : node.type !== 'tree')) {
        throw new Error(`Allowlisted file is missing or is not a regular non-executable file: ${path}`);
      }
      if (node.size !== undefined && node.size > defaults.fileBytes) throw new Error(`Allowlisted file exceeds the size limit: ${path}`);
      current = node.sha;
    }
    const blob = await this.get<{ content: string; encoding: string; size: number }>(this.#base + '/git/blobs/' + current, signal);
    if (blob.encoding !== 'base64' || blob.size > defaults.fileBytes) throw new Error(`Unsupported blob: ${path}`);
    const bytes = Buffer.from(blob.content, 'base64');
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (text.includes('\0')) throw new Error(`Allowlisted file is not text: ${path}`);
    return text;
  }
  async reconcile(step: NonNullable<Delivery['checkpoint']>, entry: Entry, signal: AbortSignal) {
    const delivery = entry.delivery!;
    const branch = delivery.branch!;
    const ref = await this.optional<Ref>(this.#base + '/git/ref/heads/' + encode(branch), signal);
    if (!ref) return;
    if (step === 'branch') return ref.object.sha === delivery.artifact!.base ? ref : undefined;
    if (step === 'commit') {
      const commit = await this.get<Commit>(this.#base + '/commits/' + ref.object.sha, signal);
      return commit.commit.message.includes(commitMarker(entry)) ? ref : undefined;
    }
    return this.findPull(entry, signal);
  }
  private async findPull(entry: Entry, signal: AbortSignal) {
    const matches = await this.list<Pull>(this.#base + '/pulls?state=all&head=' + encode(this.#owner + ':' + entry.delivery!.branch), signal);
    return matches.find(pull => pull.body?.includes(pullMarker(entry)));
  }
  async writeBranch(branch: string, base: string, signal: AbortSignal) {
    return this.get<Ref>(this.#base + '/git/refs', signal, { ref: 'refs/heads/' + branch, sha: base });
  }
  async writeCommit(entry: Entry, signal: AbortSignal) {
    const delivery = entry.delivery!;
    const expectedHeadOid = entry.job.commit ?? delivery.artifact!.base;
    const result = await this.get<{ data?: { createCommitOnBranch: { commit: { oid: string } } }; errors?: { type?: string }[] }>('/graphql', signal, {
      query: 'mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }',
      variables: { input: {
        branch: { repositoryNameWithOwner: this.repository, branchName: delivery.branch! },
        expectedHeadOid, message: { headline: `Personal: update for issue #${entry.job.thread}`, body: commitMarker(entry) },
        fileChanges: { additions: Object.entries(delivery.artifact!.files).map(([path, text]) =>
          ({ path, contents: Buffer.from(text).toString('base64') })) },
      } },
    });
    if (result.errors?.some(error => error.type === 'FORBIDDEN')) {
      throw new GitHubApiError(403, 'Contents: write', true);
    }
    const oid = result.data?.createCommitOnBranch?.commit?.oid;
    if (!oid || !sha.test(oid)) throw new Error('GitHub could not confirm the commit');
    return { object: { sha: oid } };
  }
  async writePull(entry: Entry, signal: AbortSignal) {
    const { name } = await this.head(signal);
    return this.get<Pull>(this.#base + '/pulls', signal, {
      draft: true, head: entry.delivery!.branch, base: name,
      title: `Personal work for #${entry.job.thread}`,
      body: `Work requested in #${entry.job.thread}.\n\n${pullMarker(entry)}`,
    });
  }
  private commentPath(entry: Entry) {
    return this.#base + '/issues/' + entry.input.thread + '/comments';
  }
  async findReply(entry: Entry, account: string, signal: AbortSignal) {
    const marker = replyMarker(entry);
    const comments = await this.list<Comment>(this.commentPath(entry) + '?per_page=100', signal);
    return comments.find(comment => comment.user?.login.toLowerCase() === account.toLowerCase() && comment.body.includes(marker))?.html_url;
  }
  async writeReply(entry: Entry, signal: AbortSignal) {
    const delivery = entry.delivery!;
    const artifact = delivery.artifact;
    const proof = artifact ? [
      '', delivery.url ? `Draft PR: ${delivery.url}` : 'Patch saved locally. Use /jobs in Personal for its path.',
      ...artifact.checks, `Patch SHA-256: ${artifact.sha256}`,
      ...(delivery.publish === 'approval' ? ['Publishing is awaiting authorization.'] : []),
    ] : [];
    const result = await this.get<Comment>(this.commentPath(entry), signal, {
      body: [delivery.text, ...proof, '', replyMarker(entry)].join('\n'),
    });
    if (!result.html_url) throw new Error('GitHub did not return a comment receipt');
    return result.html_url;
  }
}

const commitMarker = (entry: Entry) => 'anys-super-event:' + digest(entry.input.id).slice(0, 24);
const pullMarker = (entry: Entry) => markerPrefix + 'job:' + entry.job.id + ' -->';
const replyMarker = (entry: Entry) => markerPrefix + 'reply:' + digest(entry.input.id + (entry.delivery?.replyVersion ? ':' + entry.delivery.replyVersion : '')).slice(0, 24) + ' -->';
