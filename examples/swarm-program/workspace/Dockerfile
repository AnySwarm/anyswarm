ARG BASE=node:24.21.0-bookworm-slim
FROM $BASE
USER root
RUN if ! test -x /usr/bin/python3; then apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*; fi \
 && if ! test -e /usr/bin/node; then ln -s /usr/local/bin/node /usr/bin/node; fi
COPY package.json /opt/anyswarm/package.json
COPY dist/src/ /opt/anyswarm/dist/src/
WORKDIR /workspace
ARG INSTALL_PI=0
RUN if test "$INSTALL_PI" = 1; then npm install --prefix /opt/anyswarm-backends --omit=dev --ignore-scripts --no-fund --no-audit @earendil-works/pi-coding-agent@1.10.0; fi

ARG INSTALL_CODEX=0
ARG CODEX_VERSION=0.180.0
RUN if test "$INSTALL_CODEX" = 1; then npm install --prefix /opt/anyswarm-backends --omit=dev --ignore-scripts --no-fund --no-audit @openai/codex@${CODEX_VERSION}; fi
