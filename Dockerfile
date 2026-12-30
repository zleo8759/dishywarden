# Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
# SPDX-License-Identifier: LGPL-3.0-or-later

# DishyWarden as a container image (linux/amd64, linux/arm64). How to run it:
# docs/DishyWarden-User-Manual.md, section 3.4. Publishing: CLAUDE.md, "Docker".

# Everything built is plain JavaScript, so this stage runs on the build machine;
# better-sqlite3 brings its binaries for every platform along.
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS build
ARG TARGETARCH
WORKDIR /src
COPY package.json package-lock.json ./
COPY server/package.json server/
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev --ignore-scripts --no-audit --no-fund
RUN set -eu; \
  case "$TARGETARCH" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) echo "unsupported: $TARGETARCH"; exit 1 ;; esac; \
  sqlite=node_modules/better-sqlite3; \
  test -f "$sqlite/prebuilds/linux-$arch.node"; \
  find "$sqlite/prebuilds" -type f ! -name "linux-$arch.node" -delete; \
  rm -rf "$sqlite/deps" "$sqlite/src" node_modules/sl-monitor-server; \
  mkdir -p /out/server/data /out/scripts; \
  cp -r package.json COPYING COPYING.LESSER THIRD-PARTY-NOTICES.md web node_modules /out/; \
  cp -r server/package.json server/dist server/migrations server/protos server/keys /out/server/; \
  if [ -d server/node_modules ]; then cp -r server/node_modules /out/server/; fi; \
  cp server/data/starlink_tle_snapshot.txt /out/server/data/; \
  cp -r scripts/start.mjs scripts/platform.mjs scripts/platform /out/scripts/

FROM node:22-bookworm-slim
ARG VERSION=dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="DishyWarden" \
  org.opencontainers.image.description="Starlink dish and router monitoring" \
  org.opencontainers.image.source="https://github.com/zleo8759/dishywarden" \
  org.opencontainers.image.licenses="LGPL-3.0-or-later" \
  org.opencontainers.image.version="$VERSION" \
  org.opencontainers.image.revision="$REVISION"
# For the ping and traceroute probes.
RUN apt-get update \
  && apt-get install -y --no-install-recommends iputils-ping traceroute \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build /out /app
ENV NODE_ENV=production HOME=/home/node
# A new named volume takes over this folder's owner.
RUN install -d -o node -g node -m 700 /home/node/.config /home/node/.config/sl-monitor
USER node
WORKDIR /app
VOLUME /home/node/.config/sl-monitor
EXPOSE 8731
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT||8731}/health`).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "scripts/start.mjs", "start", "--foreground"]
