FROM node:22.19.0-bookworm-slim AS typescript-build
WORKDIR /build
COPY package*.json npm-shrinkwrap*.json tsconfig.json ./
RUN if [ -f package.development.json ]; then \
      cp package.development.json package.json && cp npm-shrinkwrap.development.json npm-shrinkwrap.json; \
    fi && npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY src ./src
COPY scripts ./scripts
COPY use-cases/taskpool ./use-cases/taskpool
RUN node node_modules/typescript/bin/tsc --project use-cases/taskpool/deploy/service-hosts/tsconfig.json \
  && rm -f dist/use-cases/taskpool/package.json

FROM node:22-bookworm-slim

WORKDIR /app
RUN apt-get update \
  && apt-get install --no-install-recommends --yes ca-certificates git curl util-linux \
  && rm -rf /var/lib/apt/lists/*
COPY package.json npm-shrinkwrap.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY --from=typescript-build /build/dist ./dist
COPY use-cases/taskpool/services/judge/final-tree-proof.lean use-cases/taskpool/services/judge/lean-module-build.lean use-cases/taskpool/services/judge/lean-module-verify.lean ./dist/use-cases/taskpool/services/judge/
COPY use-cases/taskpool/services/judge/lean-module-verify.LICENSE.txt use-cases/taskpool/services/judge/lean-module-verify.NOTICE.md ./dist/use-cases/taskpool/services/judge/
COPY use-cases/taskpool/deploy/service-hosts/service-host-entrypoint.sh ./scripts/service-host-entrypoint.sh
COPY use-cases/taskpool/deploy/service-hosts/judge-peer-entrypoint.sh ./scripts/judge-peer-entrypoint.sh
RUN chmod 0555 ./scripts/service-host-entrypoint.sh ./scripts/judge-peer-entrypoint.sh

ENV ANYSWARM_SERVICE_HOST=0.0.0.0
ENV ANYSWARM_SERVICE_PORT=8787
ENV ANYSWARM_SERVICE_ID=task
ENV ANYSWARM_SERVICE_DATABASE=/var/lib/anyswarm/service.sqlite
VOLUME ["/var/lib/anyswarm"]
EXPOSE 8787
ENTRYPOINT ["./scripts/service-host-entrypoint.sh"]
