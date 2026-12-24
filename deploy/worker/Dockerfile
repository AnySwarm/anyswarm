ARG NODE_IMAGE=node:22.19.0-bookworm-slim@sha256:4a4884e8a44826194dff92ba316264f392056cbe243dcc9fd3551e71cea02b90

FROM ${NODE_IMAGE} AS local-executor
COPY --chown=0:0 executor/ /executor/
RUN cd /executor \
  && sha256sum --quiet --check SHA256SUMS \
  && mkdir -p /executor/program/node_modules \
  && tar -xf program.tar -C /executor/program/node_modules

FROM ${NODE_IMAGE}

ARG EXECUTOR_VERSION
ARG EXECUTOR_ENTRY
ARG WORKER_EXECUTOR
LABEL org.opencontainers.image.source="https://github.com/AnySwarm/anyswarm" \
      org.opencontainers.image.description="AnySwarm OpenSandbox Worker with the selected local executor"

# The slim base has Node's bundled CA roots but not the OS CA bundle yet.
RUN node -e 'console.log(require("node:tls").rootCertificates.join("\n"))' > /tmp/apt-bootstrap-ca.pem \
  && sed -i 's@http://deb.debian.org/@https://deb.debian.org/@g' /etc/apt/sources.list.d/debian.sources \
  && apt-get -o Acquire::https::CaInfo=/tmp/apt-bootstrap-ca.pem -o Acquire::https::Timeout=30 update \
  && apt-get -o Acquire::https::CaInfo=/tmp/apt-bootstrap-ca.pem -o Acquire::https::Timeout=30 \
    install --no-install-recommends --yes bash ca-certificates curl git jq python3 python-is-python3 ripgrep util-linux \
  && rm -rf /var/lib/apt/lists/* /tmp/apt-bootstrap-ca.pem

WORKDIR /opt/anyswarm
COPY --chown=0:0 package.json npm-shrinkwrap.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

COPY --from=local-executor --chown=0:0 /executor/program/ /opt/anyswarm/executor/
RUN cd /opt/anyswarm/executor \
  && mkdir -p node_modules/.bin \
  && ln -s "/opt/anyswarm/executor/$EXECUTOR_ENTRY" "node_modules/.bin/$WORKER_EXECUTOR" \
  && case "$WORKER_EXECUTOR" in \
       pi) test "$(node_modules/.bin/pi --version)" = "$EXECUTOR_VERSION" ;; \
       codex) test "$(node_modules/.bin/codex --version)" = "codex-cli $EXECUTOR_VERSION" ;; \
       *) exit 1 ;; \
     esac

# Archive build contexts can carry the host checkout's UID and GID.
COPY --chown=0:0 dist/src /opt/anyswarm/dist/src
COPY --chown=0:0 dist/use-cases/taskpool/cli.js /opt/anyswarm/dist/use-cases/taskpool/cli.js
COPY --chown=0:0 \
  dist/scripts/opensandbox-agent-worker.js dist/scripts/sandbox-project.js \
  dist/scripts/core-work-dir.js \
  dist/scripts/pi-session-bridge.js dist/scripts/pi-session-controller.js dist/scripts/pi-message-identity.js \
  dist/scripts/pi-session-diagnostics.js dist/scripts/pi-service-tools.js \
  dist/scripts/rpc-submissions.js dist/scripts/pi-rpc-submissions.js dist/scripts/core-session-fork.js \
  dist/scripts/codex-app-server-driver.js dist/scripts/worker-executor-adapter.js \
  dist/scripts/project-install.js dist/scripts/project-processes.js \
  dist/scripts/swarm.js dist/scripts/git-credential-peermesh.js /opt/anyswarm/dist/scripts/
COPY --chown=0:0 deploy/worker/pi-models.json /opt/anyswarm/pi-agent/models.json
# Git archives may mark source directories group-writable. Protect all
# compiled files and the parent directories checked by the worker.
RUN chmod 0755 /opt/anyswarm \
  && chmod -R u=rwX,go=rX /opt/anyswarm/dist \
  && chmod 0555 /opt/anyswarm/dist/scripts/swarm.js \
  && chmod 0555 /opt/anyswarm/dist/scripts/git-credential-peermesh.js \
  && git config --system credential.helper /opt/anyswarm/dist/scripts/git-credential-peermesh.js \
  && git config --system credential.useHttpPath true \
  && ln -s /opt/anyswarm/dist/scripts/swarm.js /usr/local/bin/swarm \
  && ln -s /opt/anyswarm/dist/scripts/opensandbox-agent-worker.js /opt/anyswarm/agent-worker.mjs \
  && ln -s /opt/anyswarm/dist/scripts/sandbox-project.js /opt/anyswarm/sandbox-project.mjs \
  && mkdir -p /workspace /opt/anyswarm/pi-agent \
  && case "$WORKER_EXECUTOR" in \
       pi) node /opt/anyswarm/dist/scripts/pi-session-bridge.js --check-sdk ;; \
       codex) /opt/anyswarm/executor/node_modules/.bin/codex app-server --help >/dev/null ;; \
     esac

ENV PATH="/opt/anyswarm/executor/node_modules/.bin:/opt/anyswarm/node_modules/.bin:${PATH}" \
    PI_CODING_AGENT_DIR="/opt/anyswarm/pi-agent" \
    ANYSWARM_PI_VERSION="${EXECUTOR_VERSION}" \
    ANYSWARM_AGENT_WORKER="/opt/anyswarm/agent-worker.mjs"

# Agent credentials are supplied at runtime.
ENTRYPOINT ["node", "/opt/anyswarm/dist/scripts/opensandbox-agent-worker.js"]
