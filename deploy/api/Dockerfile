# syntax=docker/dockerfile:1.7

ARG NODE_IMAGE=node:22-bookworm-slim

FROM ${NODE_IMAGE} AS build
ENV PNPM_HOME=/pnpm
ENV PATH=${PNPM_HOME}:${PATH}
WORKDIR /workspace

RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable \
    && corepack prepare pnpm@10.33.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/server/package.json packages/server/package.json
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @huaixu/server...

COPY packages/shared packages/shared
COPY packages/server packages/server
COPY deploy/api/run-with-secrets.mjs /usr/local/bin/run-with-secrets.mjs
COPY deploy/api/run-migration-with-secrets.mjs /usr/local/bin/run-migration-with-secrets.mjs

RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm build:shared \
    && pnpm --filter @huaixu/server prisma:generate \
    && pnpm build:server \
    && PRISMA_SKIP_POSTINSTALL_GENERATE=true pnpm --filter @huaixu/server deploy --prod --legacy /opt/server \
    && test -f /opt/server/dist/main.js \
    && rm -rf /opt/server/src /opt/server/test /opt/server/prisma

# deploy creates a fresh pnpm store. Resolve each @prisma/client symlink
# separately so peer-dependency suffixes need not match across the two stores.
RUN src="$(realpath packages/server/node_modules/@prisma/client)/../../.prisma/client" \
    && dest="$(realpath /opt/server/node_modules/@prisma/client)/../../.prisma/client" \
    && mkdir -p "$dest" \
    && cp -a "$src/." "$dest/" \
    && cd /opt/server \
    && node -e "require('@huaixu/shared'); const { PrismaClient } = require('@prisma/client'); new PrismaClient(); require(process.argv[1])" "$dest"/libquery_engine-*.so.node

FROM build AS migrator
RUN groupadd --system --gid 10001 app \
    && useradd --system --uid 10001 --gid app --home-dir /tmp/app --shell /usr/sbin/nologin app
ENV HOME=/tmp/app
WORKDIR /workspace
USER 10001:10001
ENTRYPOINT ["node", "/usr/local/bin/run-migration-with-secrets.mjs"]
CMD ["/workspace/packages/server/node_modules/.bin/prisma", "migrate", "deploy", "--schema", "/workspace/packages/server/prisma/schema.prisma"]

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
ENV PORT=3000
ENV HOME=/tmp/app
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 app \
    && useradd --system --uid 10001 --gid app --home-dir /tmp/app --shell /usr/sbin/nologin app

COPY --from=build --chown=10001:10001 /opt/server /app
COPY --from=build /usr/local/bin/run-with-secrets.mjs /usr/local/bin/run-with-secrets.mjs

USER 10001:10001
EXPOSE 3000
ENTRYPOINT ["node", "/usr/local/bin/run-with-secrets.mjs"]
CMD ["node", "dist/main.js"]
