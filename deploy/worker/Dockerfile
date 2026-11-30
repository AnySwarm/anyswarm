ARG NODE_IMAGE=node:22.19.0-bookworm-slim

FROM ${NODE_IMAGE} AS typescript-build
WORKDIR /build
COPY package.json npm-shrinkwrap.json tsconfig.json ./
RUN npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY src ./src
COPY scripts ./scripts
COPY examples/taskpool/cli.ts ./examples/taskpool/cli.ts
COPY deploy/worker/tsconfig.json ./deploy/worker/tsconfig.json
RUN node node_modules/typescript/bin/tsc --project deploy/worker/tsconfig.json

FROM ${NODE_IMAGE}

ARG PI_VERSION=1.3.0
ARG CODEX_VERSION=0.172.0
ARG WORKER_EXECUTOR=both
LABEL org.opencontainers.image.source="https://github.com/AnySwarm/anyswarm" \
      org.opencontainers.image.description="AnySwarm OpenSandbox Agent Worker (Pi + Codex + swarm CLI)" \
      org.anyswarm.opensandbox.pi-version="${PI_VERSION}" \
      org.anyswarm.opensandbox.codex-version="${CODEX_VERSION}" \
      org.anyswarm.opensandbox.worker-executors="${WORKER_EXECUTOR}" \
      org.anyswarm.opensandbox.provider="openai" \
      org.anyswarm.opensandbox.worker-protocol="anyswarm-core-v2" \
      org.anyswarm.opensandbox.file-protocol="file-tree-v1"

RUN apt-get update \
  && apt-get install --no-install-recommends --yes bash ca-certificates curl git jq python3 python-is-python3 ripgrep util-linux \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/anyswarm
COPY --chown=0:0 package.json npm-shrinkwrap.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
  && case "$WORKER_EXECUTOR" in pi|codex|both|none) ;; *) exit 1 ;; esac \
  && if [ "$WORKER_EXECUTOR" = pi ] || [ "$WORKER_EXECUTOR" = both ]; then \
    npm install --prefix /opt/anyswarm/executor --no-save --ignore-scripts --no-audit --no-fund "@earendil-works/pi-coding-agent@${PI_VERSION}" \
    && test "$(/opt/anyswarm/executor/node_modules/.bin/pi --version)" = "$PI_VERSION"; \
  fi \
  && if [ "$WORKER_EXECUTOR" = codex ] || [ "$WORKER_EXECUTOR" = both ]; then \
    npm install --global --omit=dev --ignore-scripts --no-audit --no-fund "@openai/codex@${CODEX_VERSION}" \
    && test "$(codex --version)" = "codex-cli ${CODEX_VERSION}"; \
  fi

# Archive build contexts can carry the host checkout's UID and GID.
COPY --from=typescript-build --chown=0:0 /build/dist/src /opt/anyswarm/dist/src
COPY --from=typescript-build --chown=0:0 /build/dist/examples/taskpool/cli.js /opt/anyswarm/dist/examples/taskpool/cli.js
COPY --from=typescript-build --chown=0:0 \
  /build/dist/scripts/opensandbox-agent-worker.js /build/dist/scripts/sandbox-project.js \
  /build/dist/scripts/core-work-dir.js \
  /build/dist/scripts/pi-session-bridge.js /build/dist/scripts/pi-session-controller.js /build/dist/scripts/pi-message-identity.js \
  /build/dist/scripts/pi-session-diagnostics.js \
  /build/dist/scripts/rpc-submissions.js /build/dist/scripts/pi-rpc-submissions.js /build/dist/scripts/core-session-fork.js \
  /build/dist/scripts/codex-app-server-driver.js /build/dist/scripts/worker-executor-adapter.js \
  /build/dist/scripts/project-install.js /build/dist/scripts/project-processes.js \
  /build/dist/scripts/swarm.js /build/dist/scripts/git-credential-peermesh.js /opt/anyswarm/dist/scripts/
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
  && mkdir -p /workspace /opt/anyswarm/pi-agent

ENV PATH="/opt/anyswarm/executor/node_modules/.bin:/opt/anyswarm/node_modules/.bin:${PATH}" \
    PI_CODING_AGENT_DIR="/opt/anyswarm/pi-agent" \
    ANYSWARM_PI_VERSION="${PI_VERSION}" \
    ANYSWARM_AGENT_WORKER="/opt/anyswarm/agent-worker.mjs"

# The image contains the Worker, Pi and Codex CLIs, the Pi model catalog,
# shell tools and swarm CLI. Agent credentials are supplied at runtime.
ENTRYPOINT ["node", "/opt/anyswarm/dist/scripts/opensandbox-agent-worker.js"]
