# syntax=docker/dockerfile:1.7
# Web image: the Next.js app (apps/web) as a standalone server on port 3200, behind Caddy with the
# hub (compose.proxy.yaml). Build from the repository root: docker build -f apps/web/Dockerfile .
#
# Build arguments, both written into the build (changing one needs a new image):
#   HUB_URL                 the hub's origin for the `/api` rewrite (default http://hub:3000, the
#                           hub on the compose network); also the runtime default, which server
#                           rendering reads on every request
#   NEXT_PUBLIC_SENTRY_DSN  Sentry DSN of the browser and server error reports; empty: off

ARG NODE_IMAGE=node:26-slim

FROM ${NODE_IMAGE} AS pnpm
ENV PNPM_HOME=/pnpm
ENV PATH=/pnpm:$PATH
RUN npm install --global pnpm@10.33.0
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/web-kit/package.json packages/web-kit/

# 1. All dependencies of the web app, from the lockfile only.
FROM pnpm AS deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter web...

# 2. Next build with standalone output (next.config.ts), traced from the repository root.
FROM deps AS build
ARG HUB_URL=http://hub:3000
ARG NEXT_PUBLIC_SENTRY_DSN=
ENV HUB_URL=${HUB_URL} \
    NEXT_PUBLIC_SENTRY_DSN=${NEXT_PUBLIC_SENTRY_DSN} \
    NEXT_TELEMETRY_DISABLED=1
COPY tsconfig.base.json ./
COPY packages/contracts packages/contracts
COPY packages/web-kit packages/web-kit
COPY apps/web apps/web
# Served at /install.sh and /install.ps1; the build copies them into public/.
COPY packaging/install/install.sh packaging/install/install.ps1 packaging/install/
RUN pnpm --filter web build

# 3. Runtime: the traced server, its static files and public assets; no pnpm, no sources, non-root.
FROM ${NODE_IMAGE} AS runtime
ARG HUB_URL=http://hub:3000
WORKDIR /app
# HOSTNAME is the address server.js listens on (Docker would otherwise set it to the container id).
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HUB_URL=${HUB_URL} \
    PORT=3200 \
    HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /repo/apps/web/public ./apps/web/public
USER node
EXPOSE 3200
# A built asset: answers without the hub, so a hub restart does not mark the web unhealthy.
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3200)+'/icon.svg').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/web/server.js"]
