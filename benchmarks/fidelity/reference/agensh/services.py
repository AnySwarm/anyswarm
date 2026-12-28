"""Real disposable Gitea and Mattermost services for the upstream identity code."""

from __future__ import annotations
import base64, json, os, secrets, subprocess, sys, time, urllib.request, urllib.error
from pathlib import Path
from fixture import Board, ROOT, process, module, http


class Services:
    def __init__(self, work):
        self.work = Path(work)
        self.work.mkdir(parents=True, exist_ok=True)
        self.db = Board(self.work / "db")
        self.prefix = "fidelity-a-" + secrets.token_hex(5)
        self.network = self.prefix + "-net"
        self.containers = []
        self.password = secrets.token_hex(16)
        self.closed = False

    def start(self):
        self.db.start()
        process(
            "docker",
            "network",
            "create",
            "--internal",
            "--label",
            "anyswarm.fidelity=" + self.prefix,
            self.network,
        )
        process(
            "docker",
            "network",
            "connect",
            "--alias",
            "mysql",
            self.network,
            self.db.name,
        )

        def start(service, image, port, env, tmpfs):
            name = self.prefix + "-" + service
            self.containers.append(name)
            args = [
                "docker",
                "run",
                "-d",
                "--pull=never",
                "--name",
                name,
                "--label",
                "anyswarm.fidelity=" + self.prefix,
                "--network",
                self.network,
                "--network-alias",
                service,
                "--memory=2g",
                "--cpus=2",
                "--pids-limit=512",
                "-p",
                "127.0.0.1::" + str(port),
            ]
            for k, v in env.items():
                args += ["-e", k + "=" + v]
            for path in tmpfs:
                args += ["--tmpfs", path + ":rw,exec,mode=0777"]
            args.append(image)
            process(*args)
            obj = json.loads(process("docker", "inspect", name).stdout)[0]
            bindings = obj["NetworkSettings"]["Ports"].get(str(port) + "/tcp")
            url = (
                ("http://127.0.0.1:" + bindings[0]["HostPort"])
                if bindings
                else (
                    "http://"
                    + obj["NetworkSettings"]["Networks"][self.network]["IPAddress"]
                    + ":"
                    + str(port)
                )
            )
            return name, url

        self.gitname, self.giturl = start(
            "gitea",
            "docker.gitea.com/gitea:1.22.6",
            3000,
            {
                "GITEA__security__INSTALL_LOCK": "true",
                "GITEA__database__DB_TYPE": "sqlite3",
                "GITEA__server__ROOT_URL": "http://gitea:3000/",
                "GITEA__server__DOMAIN": "gitea",
                "GITEA__service__DISABLE_REGISTRATION": "true",
                "GITEA__actions__ENABLED": "false",
                "GITEA__log__LEVEL": "Warn",
            },
            ["/data"],
        )
        self.mmname, self.mmurl = start(
            "mattermost",
            "mattermost/mattermost-team-edition:10.6",
            8065,
            {
                "MM_SQLSETTINGS_DRIVERNAME": "mysql",
                "MM_SQLSETTINGS_DATASOURCE": "agensh:"
                + self.db.password
                + "@tcp(mysql:3306)/mattermost?charset=utf8mb4,utf8&readTimeout=30s&writeTimeout=30s",
                "MM_SERVICESETTINGS_SITEURL": "http://mattermost:8065",
                "MM_SERVICESETTINGS_ENABLELOCALMODE": "true",
                "MM_PLUGINSETTINGS_ENABLE": "true",
                "MM_PLUGINSETTINGS_ENABLEUPLOADS": "true",
                "MM_SERVICESETTINGS_ENABLEUSERACCESSTOKENS": "true",
                "MM_TEAMSETTINGS_ENABLEOPENSERVER": "true",
                "MM_EMAILSETTINGS_REQUIREEMAILVERIFICATION": "false",
                "MM_LOGSETTINGS_CONSOLELEVEL": "ERROR",
                "MM_SQLSETTINGS_MAXOPENCONNS": "30",
                "MM_SQLSETTINGS_MAXIDLECONNS": "5",
            },
            [
                "/mattermost/data",
                "/mattermost/logs",
                "/mattermost/config",
                "/mattermost/plugins",
                "/mattermost/client/plugins",
            ],
        )
        for name, url, path in [
            (self.gitname, self.giturl, "/api/v1/version"),
            (self.mmname, self.mmurl, "/api/v4/system/ping"),
        ]:
            deadline = time.monotonic() + 120
            while time.monotonic() < deadline:
                try:
                    if http(url + path):
                        break
                except OSError:
                    time.sleep(0.3)
            else:
                (self.work / (name + ".log")).write_bytes(
                    process("docker", "logs", name).stdout
                )
                raise RuntimeError("Scoped " + name + " did not start")
        process(
            "docker",
            "exec",
            "--user",
            "git",
            self.gitname,
            "gitea",
            "--config",
            "/data/gitea/conf/app.ini",
            "admin",
            "user",
            "create",
            "--username",
            "chairman",
            "--password",
            self.password,
            "--email",
            "chairman@agensh.local",
            "--admin",
            "--must-change-password=false",
        )
        self.env = {
            **os.environ,
            "GITEA_HOST": self.giturl,
            "GITEA_ADMIN_USER": "chairman",
            "GITEA_ADMIN_PASSWORD": self.password,
            "GITEA_ORG": "team",
            "AGENTS": "worker1,worker2,worker3,worker4",
            "REPOS": "main",
            "BOOTSTRAP_DATA_DIR": str(self.work / "bootstrap"),
            "MATTERMOST_HOST": self.mmurl,
            "MATTERMOST_ADMIN_USER": "mmadmin",
            "MATTERMOST_ADMIN_PASSWORD": self.password,
            "MATTERMOST_ADMIN_EMAIL": "mmadmin@agensh.local",
            "MATTERMOST_TEAM_NAME": "team",
            "MATTERMOST_TEAM_DISPLAY": "team",
        }
        bootstrap = process(
            "bash",
            ROOT / "core/docker/bootstrap/bootstrap.sh",
            env=self.env,
            timeout=240,
        )
        (self.work / "bootstrap.log").write_bytes(bootstrap.stderr)
        self.tokens = self.work / "bootstrap/tokens"
        self.git_token = (self.tokens / "admin.token").read_text().strip()
        issue = self.api(
            "POST",
            self.giturl + "/api/v1/repos/team/main/issues",
            {
                "title": "Reconstruct document conversion",
                "body": "Implement the fixed document conversion task using peer evidence.",
            },
            "token " + self.git_token,
        )
        if issue["number"] != 1:
            raise RuntimeError("Task was not first issue")
        path = self.work / "plugin"
        path.mkdir()
        name = self.prefix + "-plugin"
        process(
            "docker",
            "create",
            "--name",
            name,
            "--label",
            "anyswarm.fidelity=" + self.prefix,
            "anyswarm-fidelity-agensh-secret:b1b4a11",
        )
        try:
            process(
                "docker",
                "cp",
                name + ":/app/retired-accounts.tar.gz",
                path / "retired-accounts.tar.gz",
            )
        finally:
            process("docker", "rm", name)
        sys.path.insert(0, str(ROOT / "core/common"))
        self.identity = module("agensh_identities", "core/secret-service/identities.py")
        self.identity.PLUGIN_BUNDLE = path / "retired-accounts.tar.gz"
        os.environ.update(
            {
                k: self.env[k]
                for k in [
                    "GITEA_HOST",
                    "GITEA_ORG",
                    "MATTERMOST_HOST",
                    "MATTERMOST_ADMIN_USER",
                    "MATTERMOST_ADMIN_PASSWORD",
                    "REPOS",
                ]
            }
        )
        self.identityService = self.identity.Identities(
            self.tokens,
            self.work / "identities",
            ["worker1", "worker2", "worker3", "worker4"],
        )
        return self

    def api(self, method, url, payload=None, auth=None):
        headers = {"Content-Type": "application/json"}
        if auth:
            headers["Authorization"] = auth
        request = urllib.request.Request(
            url,
            data=None if payload is None else json.dumps(payload).encode(),
            headers=headers,
            method=method,
        )
        with urllib.request.urlopen(request, timeout=30) as r:
            content = r.read()
            return json.loads(content) if content else None

    def status(self, url, auth):
        try:
            self.api("GET", url, auth=auth)
            return 200
        except urllib.error.HTTPError as e:
            return e.code

    def close(self):
        for name in self.containers:
            log = subprocess.run(
                ["docker", "logs", name], capture_output=True, timeout=30
            )
            (self.work / (name + ".log")).write_bytes(log.stdout + log.stderr)
        for name in reversed(self.containers):
            subprocess.run(
                ["docker", "rm", "--force", "--volumes", name],
                capture_output=True,
                timeout=60,
            )
        self.db.close()
        subprocess.run(
            ["docker", "network", "rm", self.network], capture_output=True, timeout=30
        )
        if process(
            "docker", "ps", "-aq", "--filter", "label=anyswarm.fidelity=" + self.prefix
        ).stdout.strip():
            raise RuntimeError("Scoped service container remains")
        networks = process(
            "docker",
            "network",
            "ls",
            "-q",
            "--filter",
            "label=anyswarm.fidelity=" + self.prefix,
        ).stdout.strip()
        if networks:
            raise RuntimeError("Scoped service network remains")
        self.closed = True
