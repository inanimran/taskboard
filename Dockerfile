# syntax=docker/dockerfile:1

# Build the web UI and bundle the server with esbuild (already in the pnpm lockfile), then assemble
# /out with only what runs: the server bundles, migrations, the web build and the better-sqlite3 addon.
FROM node:26-bookworm-slim AS build
WORKDIR /src
COPY . .
# The pnpm version named in package.json.
RUN npm install --global "$(node -p "require('./package.json').packageManager")"
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @taskboard/frontend build

# pino is CommonJS and needs a require function in esbuild's ESM bundles.
RUN ESBUILD=$(find node_modules/.pnpm -path "*@esbuild+linux-$(node -p process.arch)*/node_modules/@esbuild/*/bin/esbuild" -print -quit) \
 && test -n "$ESBUILD" \
 && for entry in main:server backup:backup cli:user; do \
      "$ESBUILD" "apps/server/src/${entry%%:*}.ts" --bundle --platform=node --format=esm --target=node26 \
        --external:better-sqlite3 --outfile="/out/${entry##*:}.mjs" --log-level=warning \
        --banner:js="import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" \
        || exit 1; \
    done \
 && cp -r packages/database/drizzle /out/drizzle \
 && cp -r apps/frontend/dist /out/web \
 && cp package.json LICENSE /out/ \
 && pnpm -r licenses list --prod --json | node scripts/third-party-licenses.mjs > /out/THIRD-PARTY-LICENSES.txt

# better-sqlite3 has no runtime dependencies; keep its JS and the one native addon for this
# platform, and drop the bundled SQLite sources and the other platforms' prebuilds.
RUN SRC=$(readlink -f packages/database/node_modules/better-sqlite3) \
 && DST=/out/node_modules/better-sqlite3 \
 && mkdir -p "$DST/prebuilds" \
 && cp -r "$SRC/package.json" "$SRC/LICENSE" "$SRC/lib" "$DST/" \
 && if [ -f "$SRC/build/Release/better_sqlite3.node" ]; then \
      mkdir -p "$DST/build/Release" && cp "$SRC/build/Release/better_sqlite3.node" "$DST/build/Release/"; \
    else \
      cp "$SRC/prebuilds/linux-$(node -p process.arch).node" "$DST/prebuilds/"; \
    fi \
 && cd /out && node -e "new (require('better-sqlite3'))(':memory:').prepare('select 1').get()" \
 && mkdir /data

# Distroless: Node and glibc/libstdc++ only, no shell or package manager.
FROM gcr.io/distroless/nodejs26-debian13:nonroot AS runtime
# `node` on PATH keeps `docker exec <container> node ...` (backup.sh, restore.sh) working.
ENV PATH=/nodejs/bin:/usr/local/bin:/usr/bin:/bin \
    NODE_ENV=production \
    DATA_DIR=/data \
    PORT=4820 \
    HOST=0.0.0.0 \
    WEB_DIST=/app/web \
    MIGRATIONS_DIR=/app/drizzle
WORKDIR /app
COPY --from=build /out /app
# uid 1000 matches earlier images, so existing ./data volumes stay writable.
COPY --from=build --chown=1000:1000 /data /data
USER 1000:1000
VOLUME ["/data"]
EXPOSE 4820
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 4820) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
# Clear the base image's node entrypoint so commands like `compose run taskboard node -e ...` work.
ENTRYPOINT []
CMD ["node", "/app/server.mjs"]
