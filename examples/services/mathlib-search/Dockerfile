FROM node:22.19.0-bookworm-slim AS typescript-build
WORKDIR /build
COPY package*.json npm-shrinkwrap*.json tsconfig.json ./
RUN if [ -f package.development.json ]; then \
      cp package.development.json package.json && cp npm-shrinkwrap.development.json npm-shrinkwrap.json; \
    fi && npm ci --include=dev --ignore-scripts --no-audit --no-fund
COPY src ./src
COPY scripts ./scripts
COPY use-cases/taskpool ./use-cases/taskpool
COPY examples/services/mathlib-search ./examples/services/mathlib-search
RUN node node_modules/typescript/bin/tsc --project examples/services/mathlib-search/tsconfig.json \
  && rm -f dist/use-cases/taskpool/package.json

FROM node:22-bookworm-slim

WORKDIR /app
COPY package.json npm-shrinkwrap.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY --from=typescript-build /build/dist ./dist

ENV MATHLIB_SEARCH_HOST=0.0.0.0
ENV MATHLIB_SEARCH_PORT=8787
EXPOSE 8787
CMD ["node", "dist/examples/services/mathlib-search/main.js"]
