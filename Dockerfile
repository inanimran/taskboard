# syntax=docker/dockerfile:1

# Build the web UI and bundle the server and Postgres client with esbuild (already in the pnpm
# lockfile), then assemble /out with only what runs: the bundles, migrations and the web build.
FROM node:26-bookworm-slim AS build
WORKDIR /src
COPY . .
# The pnpm version named in package.json.
RUN npm install --global "$(node -p "require('./package.json').packageManager")"
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @taskboard/frontend build

# The bundles are ESM; CommonJS dependencies such as pino and pg need a require function.
# pg-native is optional and never installed; keep it external so pg uses its JavaScript client.
# sharp makes image previews with a library in machine code, so it is copied as it is.
RUN ESBUILD=$(find node_modules/.pnpm -path "*@esbuild+linux-$(node -p process.arch)*/node_modules/@esbuild/*/bin/esbuild" -print -quit) \
 && test -n "$ESBUILD" \
 && for entry in main:server cli:user; do \
      "$ESBUILD" "apps/server/src/${entry%%:*}.ts" --bundle --platform=node --format=esm --target=node26 \
        --external:pg-native --external:sharp --outfile="/out/${entry##*:}.mjs" --log-level=warning \
        --banner:js="import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" \
        || exit 1; \
    done \
 && cp -r packages/database/drizzle /out/drizzle \
 && cp -r apps/frontend/dist /out/web \
 && cp package.json LICENSE /out/ \
 && mkdir -p /out/node_modules /empty \
 && cd "$(realpath apps/server/node_modules/sharp)/.." \
 && cp -rL sharp detect-libc semver @img /out/node_modules/ \
 && cd /src \
 && pnpm -r licenses list --prod --json \
    | node scripts/third-party-licenses.mjs /out/node_modules/@img/* > /out/THIRD-PARTY-LICENSES.txt

# Distroless: Node and glibc only, no shell or package manager.
FROM gcr.io/distroless/nodejs26-debian13:nonroot AS runtime
# `node` on PATH keeps `docker exec <container> node /app/user.mjs` working.
# Fewer memory pools: the image library would otherwise keep about 140 MB more after large pictures.
ENV PATH=/nodejs/bin:/usr/local/bin:/usr/bin:/bin \
    NODE_ENV=production \
    MALLOC_ARENA_MAX=2 \
    PORT=4820 \
    HOST=0.0.0.0 \
    WEB_DIST=/app/web \
    MIGRATIONS_DIR=/app/drizzle
WORKDIR /app
COPY --from=build /out /app
# A new named volume takes its owner from the folder it is mounted on.
COPY --from=build --chown=1000:1000 /empty /data/files
USER 1000:1000
EXPOSE 4820
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 4820) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
# Clear the base image's node entrypoint so commands like `compose run taskboard node -e ...` work.
ENTRYPOINT []
CMD ["node", "/app/server.mjs"]
