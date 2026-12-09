# TikTok reader: Camoufox (a patched Firefox) for the search page, HTTP for comments. Built on the VPS:
#   docker compose ... -f compose.tiktok.yaml build tiktok-reader
# Node 22.18+ runs the TypeScript sources directly (type stripping); nothing is compiled.
FROM node:22-bookworm-slim

# Checksums of the Camoufox build the dependency scan recorded; a different download fails the build.
ARG CAMOUFOX_SHA256_AMD64=5720d45b894ce1770543de024c6f10d514b38be560fa2dc3226b3d8586caf672
ARG CAMOUFOX_SHA256_ARM64=60447260af8bebdb0ec3f2aa72f687b879e5598367303de2e3fdbc7a5be8c124
ARG TARGETARCH

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates libgtk-3-0 libdbus-glib-1-2 libasound2 libx11-xcb1 libxt6 libxtst6 \
      libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libxcursor1 libxi6 libxrender1 \
      libpangocairo-1.0-0 libcairo-gobject2 libgdk-pixbuf-2.0-0 libfontconfig1 libfreetype6 \
    && rm -rf /var/lib/apt/lists/*

ENV CAMOUFOX_INSTALL_DIR=/opt/camoufox NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

RUN npx camoufox-js fetch \
    && node -e 'const fs=require("fs"),p=require("path");const want=process.argv[1]==="arm64"?process.argv[3]:process.argv[2];const find=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?find(p.join(d,e.name)):e.name==="version.json"?[p.join(d,e.name)]:[]);const v=find("/opt/camoufox").map(f=>JSON.parse(fs.readFileSync(f,"utf8")));if(!v.length||v.some(x=>x.sha256!==want)){console.error("camoufox checksum mismatch");process.exit(1)}' \
       "$TARGETARCH" "$CAMOUFOX_SHA256_AMD64" "$CAMOUFOX_SHA256_ARM64" \
    && rm -f /opt/camoufox/GeoLite2-City.mmdb \
    && chmod -R a+rX /opt/camoufox

COPY src ./src
RUN mkdir -p /profile && chown node:node /profile
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e 'fetch("http://127.0.0.1:8080/health").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))'
CMD ["node", "src/server.ts"]
