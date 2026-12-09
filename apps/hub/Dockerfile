# syntax=docker/dockerfile:1.7
# Hub image: the Nest hub (SWC build), API only. The web app (apps/web, Next.js) runs as its own server.
# Build from the repository root: docker build -f apps/hub/Dockerfile .
#
# The runtime keeps the pnpm workspace layout: @gomfeed/contracts is a workspace symlink
# to its TypeScript source, which Node strips at load time (Node refuses to strip types under
# node_modules, so the package must stay a symlink into /app/packages, never a copied folder).

ARG NODE_IMAGE=node:26-slim

FROM ${NODE_IMAGE} AS pnpm
ENV PNPM_HOME=/pnpm
ENV PATH=/pnpm:$PATH
RUN npm install --global pnpm@10.33.0
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/hub/package.json apps/hub/
COPY packages/contracts/package.json packages/contracts/

# 1. All dependencies of the hub, from the lockfile only.
FROM pnpm AS deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter hub...

# 2. SWC build of the hub.
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY apps/hub apps/hub
RUN pnpm --filter hub build

# Production dependencies of the hub only (no Vite, SWC, vitest, drizzle-kit).
FROM pnpm AS prod-deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --filter hub...

# 3. Runtime: Node, psql/pg_dump 18 from PGDG for `hub migrate` backups, non-root user.
FROM ${NODE_IMAGE} AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
 && . /etc/os-release \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-18 \
 && apt-get purge -y --auto-remove curl gnupg \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production \
    HUB_ARTIFACT_DIR=/data/artifacts \
    HUB_BACKUP_DIR=/backups \
    PORT=3000 \
    HOST=0.0.0.0

COPY --from=prod-deps /repo/package.json /repo/pnpm-workspace.yaml ./
COPY --from=prod-deps /repo/node_modules ./node_modules
COPY --from=prod-deps /repo/packages/contracts ./packages/contracts
COPY --from=prod-deps /repo/apps/hub/node_modules ./apps/hub/node_modules
COPY --from=build /repo/packages/contracts/src ./packages/contracts/src
COPY --from=build /repo/apps/hub/package.json ./apps/hub/package.json
COPY --from=build /repo/apps/hub/dist ./apps/hub/dist
COPY --from=build /repo/apps/hub/drizzle ./apps/hub/drizzle
COPY --from=build /repo/apps/hub/src/platform/db/roles.sql ./apps/hub/roles.sql

RUN install -d -o node -g node /data/artifacts /backups
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# `migrate` runs the same image with: node apps/hub/dist/cli.js migrate
CMD ["node", "apps/hub/dist/main.js"]
