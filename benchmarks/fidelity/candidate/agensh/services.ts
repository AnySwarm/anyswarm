import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  api,
  type PlatformConfig,
} from '../../../../examples/swarm-program/expressiveness/reference/agensh/platform.js';
const exec = promisify(execFile);
export async function command(
  file: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
) {
  return (await exec(file, args, { ...options, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 })).stdout;
}
export class ServiceDeployment {
  readonly namespace = 'fidelity-candidate-a-' + randomBytes(6).toString('hex');
  readonly network = this.namespace + '-net';
  readonly containers: string[] = [];
  readonly password = randomBytes(20).toString('hex');
  config!: PlatformConfig;
  gitUrl = '';
  mmUrl = '';
  gitAdmin = '';
  mmAdmin = '';
  channel = '';
  mmTeam = '';
  gitTeam = 0;
  closed = false;
  constructor(readonly directory: string) {}
  async #container(
    service: string,
    image: string,
    port: number,
    environment: Record<string, string>,
    tmpfs: string[],
  ) {
    const name = this.namespace + '-' + service;
    this.containers.push(name);
    const file = join(this.directory, service + '.env');
    await writeFile(
      file,
      Object.entries(environment)
        .map(([key, value]) => key + '=' + value)
        .join('\n') + '\n',
      { mode: 0o600 },
    );
    const args = [
      'run',
      '-d',
      '--pull=never',
      '--name',
      name,
      '--label',
      'anyswarm.fidelity=' + this.namespace,
      '--network',
      this.network,
      '--network-alias',
      service,
      '--env-file',
      file,
      '--memory=2g',
      '--cpus=2',
      '--pids-limit=512',
      '-p',
      '127.0.0.1::' + port,
    ];
    for (const mount of tmpfs) args.push('--tmpfs', mount + ':rw,exec,mode=0777');
    args.push(image);
    await command('docker', args);
    const inspected = JSON.parse(await command('docker', ['inspect', name])) as Array<{
      NetworkSettings: {
        Ports: Record<string, Array<{ HostPort: string }> | null>;
        Networks: Record<string, { IPAddress: string }>;
      };
    }>;
    const settings = inspected[0].NetworkSettings,
      binding = settings.Ports[port + '/tcp'];
    return {
      name,
      url: binding?.length
        ? 'http://127.0.0.1:' + binding[0].HostPort
        : 'http://' + settings.Networks[this.network].IPAddress + ':' + port,
    };
  }
  async #ready(url: string) {
    for (let i = 0; i < 400; i++) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
        if (response.ok) return;
      } catch {}
      await delay(300);
    }
    throw Error('Independent platform did not become ready');
  }
  async start(channelName = 'town-square') {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await command('docker', [
      'network',
      'create',
      '--internal',
      '--label',
      'anyswarm.fidelity=' + this.namespace,
      this.network,
    ]);
    const mysql = await this.#container(
      'mysql',
      'mysql:8.4',
      3306,
      {
        MYSQL_ROOT_PASSWORD: this.password,
        MYSQL_DATABASE: 'mattermost',
        MYSQL_USER: 'swarm',
        MYSQL_PASSWORD: this.password,
      },
      ['/var/lib/mysql'],
    );
    for (let i = 0; ; i++) {
      try {
        await command('docker', [
          'exec',
          '--env',
          'MYSQL_PWD=' + this.password,
          mysql.name,
          'mysql',
          '--protocol=TCP',
          '-h127.0.0.1',
          '-uswarm',
          '-Dmattermost',
          '-e',
          'SELECT 1',
        ]);
        break;
      } catch {
        if (i >= 300) throw Error('Private MySQL TCP readiness failed');
        await delay(300);
      }
    }
    const git = await this.#container(
      'gitea',
      'docker.gitea.com/gitea:1.22.6',
      3000,
      {
        GITEA__security__INSTALL_LOCK: 'true',
        GITEA__database__DB_TYPE: 'sqlite3',
        GITEA__server__ROOT_URL: 'http://gitea:3000/',
        GITEA__server__DOMAIN: 'gitea',
        GITEA__service__DISABLE_REGISTRATION: 'true',
        GITEA__actions__ENABLED: 'false',
        GITEA__log__LEVEL: 'Warn',
      },
      ['/data'],
    );
    this.gitUrl = git.url;
    const mm = await this.#container(
      'mattermost',
      'mattermost/mattermost-team-edition:10.6',
      8065,
      {
        MM_SQLSETTINGS_DRIVERNAME: 'mysql',
        MM_SQLSETTINGS_DATASOURCE:
          'swarm:' +
          this.password +
          '@tcp(mysql:3306)/mattermost?charset=utf8mb4,utf8&readTimeout=30s&writeTimeout=30s',
        MM_SERVICESETTINGS_SITEURL: 'http://mattermost:8065',
        MM_SERVICESETTINGS_ENABLELOCALMODE: 'true',
        MM_PLUGINSETTINGS_ENABLE: 'true',
        MM_PLUGINSETTINGS_ENABLEUPLOADS: 'true',
        MM_SERVICESETTINGS_ENABLEUSERACCESSTOKENS: 'true',
        MM_TEAMSETTINGS_ENABLEOPENSERVER: 'true',
        MM_EMAILSETTINGS_REQUIREEMAILVERIFICATION: 'false',
        MM_LOGSETTINGS_CONSOLELEVEL: 'ERROR',
        MM_SQLSETTINGS_MAXOPENCONNS: '30',
        MM_SQLSETTINGS_MAXIDLECONNS: '5',
      },
      [
        '/mattermost/data',
        '/mattermost/logs',
        '/mattermost/config',
        '/mattermost/plugins',
        '/mattermost/client/plugins',
      ],
    );
    this.mmUrl = mm.url;
    await Promise.all([
      this.#ready(this.gitUrl + '/api/v1/version'),
      this.#ready(this.mmUrl + '/api/v4/system/ping'),
    ]);
    await command('docker', [
      'exec',
      '--user',
      'git',
      git.name,
      'gitea',
      '--config',
      '/data/gitea/conf/app.ini',
      'admin',
      'user',
      'create',
      '--username',
      'chairman',
      '--password',
      this.password,
      '--email',
      'chairman@fidelity.local',
      '--admin',
      '--must-change-password=false',
    ]);
    const gitBasic = 'Basic ' + Buffer.from('chairman:' + this.password).toString('base64');
    this.gitAdmin =
      'token ' +
      (
        await api<{ sha1: string }>(
          this.gitUrl,
          '/api/v1/users/chairman/tokens',
          'POST',
          { name: 'candidate-administration', scopes: ['all'] },
          gitBasic,
        )
      ).value.sha1;
    await api(this.gitUrl, '/api/v1/orgs', 'POST', { username: 'team', visibility: 'private' }, this.gitAdmin);
    const coders = await api<{ id: number }>(
      this.gitUrl,
      '/api/v1/orgs/team/teams',
      'POST',
      {
        name: 'coders',
        permission: 'write',
        can_create_org_repo: false,
        includes_all_repositories: true,
        units: ['repo.code', 'repo.issues', 'repo.pulls'],
        units_map: { 'repo.code': 'write', 'repo.issues': 'write', 'repo.pulls': 'write' },
      },
      this.gitAdmin,
    );
    this.gitTeam = coders.value.id;
    await api(
      this.gitUrl,
      '/api/v1/orgs/team/repos',
      'POST',
      { name: 'main', private: true, auto_init: true, default_branch: 'main' },
      this.gitAdmin,
    );
    const admin = await api<{ id: string }>(this.mmUrl, '/api/v4/users', 'POST', {
      username: 'mmadmin',
      password: this.password,
      email: 'mmadmin@fidelity.local',
    });
    const login = await api(this.mmUrl, '/api/v4/users/login', 'POST', {
      login_id: 'mmadmin',
      password: this.password,
    });
    this.mmAdmin = 'Bearer ' + login.headers.get('token');
    const team = await api<{ id: string }>(
      this.mmUrl,
      '/api/v4/teams',
      'POST',
      { name: 'team', display_name: 'Swarm team', type: 'O' },
      this.mmAdmin,
    );
    this.mmTeam = team.value.id;
    await api(
      this.mmUrl,
      '/api/v4/teams/' + this.mmTeam + '/members',
      'POST',
      { team_id: this.mmTeam, user_id: admin.value.id },
      this.mmAdmin,
    );
    const channels = await api<Array<{ id: string; name: string }>>(
      this.mmUrl,
      '/api/v4/teams/' + this.mmTeam + '/channels',
      'GET',
      undefined,
      this.mmAdmin,
    );
    const channel = channels.value.find((c) => c.name === channelName);
    this.channel =
      channel?.id ??
      (
        await api<{ id: string }>(
          this.mmUrl,
          '/api/v4/channels',
          'POST',
          {
            team_id: this.mmTeam,
            name: channelName,
            display_name: channelName,
            type: 'O',
          },
          this.mmAdmin,
        )
      ).value.id;
    await this.#plugin();
    this.config = {
      gitea: this.gitUrl,
      mattermost: this.mmUrl,
      gitAuthorization: this.gitAdmin,
      mmAuthorization: this.mmAdmin,
      organization: 'team',
      gitTeam: this.gitTeam,
      mmTeam: this.mmTeam,
      channels: [this.channel],
    };
    return this;
  }
  async #plugin() {
    const container = this.namespace + '-plugin';
    await command('docker', [
      'create',
      '--name',
      container,
      '--label',
      'anyswarm.fidelity=' + this.namespace,
      'anyswarm-fidelity-agensh-secret:b1b4a11',
    ]);
    const bundle = join(this.directory, 'retired-accounts.tar.gz');
    try {
      await command('docker', ['cp', container + ':/app/retired-accounts.tar.gz', bundle]);
    } finally {
      await command('docker', ['rm', container]);
    }
    const form = new FormData();
    form.set('plugin', new Blob([await readFile(bundle)]), 'retired-accounts.tar.gz');
    form.set('force', 'true');
    const response = await fetch(this.mmUrl + '/api/v4/plugins', {
      method: 'POST',
      headers: { authorization: this.mmAdmin },
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw Error('Retirement guard upload rejected ' + response.status);
    await api(this.mmUrl, '/api/v4/plugins/agensh-retired-accounts/enable', 'POST', undefined, this.mmAdmin);
  }
  async close() {
    for (const name of this.containers) {
      try {
        const logs = await command('docker', ['logs', name]);
        await writeFile(join(this.directory, name + '.log'), logs, { mode: 0o600 });
      } catch {}
      await command('docker', ['rm', '--force', '--volumes', name]).catch(() => {});
    }
    await command('docker', ['network', 'rm', this.network]).catch(() => {});
    const remaining = await command('docker', [
        'ps',
        '-aq',
        '--filter',
        'label=anyswarm.fidelity=' + this.namespace,
      ]),
      networks = await command('docker', [
        'network',
        'ls',
        '-q',
        '--filter',
        'label=anyswarm.fidelity=' + this.namespace,
      ]);
    if (remaining.trim() || networks.trim()) throw Error('Candidate platform resources remain');
    this.closed = true;
  }
}
