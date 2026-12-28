# Engineering-only local Worker environment. The original Legion checkout is not modified.
FROM node:24.21.0-bookworm-slim AS pi
RUN npm install --prefix /opt/fidelity-pi --no-audit --no-fund @earendil-works/pi-coding-agent@1.5.0
FROM python:3.13-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends git bash ca-certificates procps curl && rm -rf /var/lib/apt/lists/*
COPY --from=pi /usr/local/bin/node /usr/local/bin/node
COPY --from=pi /opt/fidelity-pi /opt/fidelity-pi
RUN printf '#!/bin/sh\nexec node /opt/fidelity-pi/node_modules/@earendil-works/pi-coding-agent/dist/cli.js "$@"\n' > /usr/local/bin/pi && chmod +x /usr/local/bin/pi
WORKDIR /workspace
