ARG NODE_IMAGE=node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20
FROM ${NODE_IMAGE} AS clients

RUN apt-get update \
 && apt-get install --yes --no-install-recommends python3 python3-venv git ca-certificates bash ripgrep make gcc g++ \
 && rm -r /var/lib/apt/lists/*

# Optional native clients belong to this explicit image, outside the SDK's
# dependency-free npm archive. Their credentials are supplied only at runtime.
RUN mkdir -p /opt/anyswarm-backends \
 && npm install --prefix /opt/anyswarm-backends --omit=dev --ignore-scripts --no-audit --no-fund \
      @openai/codex@0.180.0 \
      @earendil-works/pi-coding-agent@1.10.0 \
      @deepseek-ai/dsh@0.3.0-rc.2

RUN --mount=type=bind,source=freehand.tar,target=/tmp/freehand.tar,readonly \
    mkdir /tmp/freehand-source \
 && tar -xf /tmp/freehand.tar -C /tmp/freehand-source \
 && python3 -m venv /opt/freehand \
 && /opt/freehand/bin/pip install --no-cache-dir /tmp/freehand-source \
 && /opt/freehand/bin/freehand --version \
 && ln -s /opt/freehand/bin/freehand /usr/local/bin/freehand \
 && rm -r /tmp/freehand-source

FROM clients AS worker

RUN --mount=type=bind,source=package.tgz,target=/tmp/package.tgz,readonly \
    mkdir -p /opt/anyswarm \
 && tar -xzf /tmp/package.tgz --strip-components=1 -C /opt/anyswarm package/package.json package/dist/src \
 && chmod -R a+rX /opt/anyswarm \
 && if test ! -e /usr/bin/node; then ln -s /usr/local/bin/node /usr/bin/node; fi
RUN mkdir -p /workspace/projects \
 && test -r /opt/anyswarm/dist/src/native-sessions/worker.js \
 && test -r /opt/anyswarm/dist/src/environments/relay.js

ENV PATH=/opt/anyswarm-backends/node_modules/.bin:/opt/freehand/bin:/usr/local/bin:/usr/bin:/bin
WORKDIR /workspace

ARG SOURCE_REVISION
ARG ARCHIVE_SHA256
LABEL org.opencontainers.image.source="https://github.com/AnySwarm/anyswarm" \
      org.opencontainers.image.revision=${SOURCE_REVISION} \
      org.anyswarm.archive.sha256=${ARCHIVE_SHA256} \
      org.anyswarm.freehand.revision="67a968330f376e5b3791e2778caf27cd908c5781"

ENTRYPOINT ["node", "/opt/anyswarm/dist/src/environments/relay.js"]
