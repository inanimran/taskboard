# Development

You need Node 26, pnpm and Docker.

```bash
pnpm install
docker compose -f compose.dev.yaml up -d
DATABASE_URL=postgres://taskboard:taskboard@127.0.0.1:5440/taskboard pnpm --filter @taskboard/server dev
```

The server listens on 4820. Run the web app on 4830 in another terminal:

```bash
pnpm --filter @taskboard/frontend dev
```

The server prints a setup code for your first account. To skip that, set `TASKBOARD_USERNAME`,
`TASKBOARD_EMAIL` and `TASKBOARD_PASSWORD` before the command. The server reads `DATABASE_URL`; the command above
uses the Postgres from `compose.dev.yaml`.

## Folders

| Folder              | What it holds                               |
| ------------------- | ------------------------------------------- |
| `packages/config`   | Environment settings, read and checked      |
| `packages/database` | Tables, migrations and opening the database |
| `packages/platform` | Users, sessions, tokens and sign-in limits  |
| `packages/core`     | All task logic                              |
| `packages/client`   | Typed client for the REST API               |
| `apps/server`       | REST API, live updates and MCP (Hono)       |
| `apps/frontend`     | Web app (React, Vite, Tailwind)             |
| `apps/cli`          | Command line tool                           |

[AGENTS.md](../../AGENTS.md) says what belongs where. Read the [design guide](design.md) before changing a screen.

## Checks

```bash
pnpm typecheck && pnpm lint && pnpm test
```

Tests use the Postgres from `compose.dev.yaml`, or `TEST_DATABASE_URL` if set. Start it first. Each test creates its
own `tb_test_` database and removes it afterwards.

## Logging

The server logs with `log` from `apps/server/src/log.ts`; that is the only file that imports pino. Use the
fixed fields (`requestId`, `actor`, `userId`, `method`, `path`, `status`, `ms`, `tool`, `ok`, `ip`, `reason`, `err`,
`component`, `workspaceId`). Messages are fixed words and values go in fields; settings paths at startup are the exception.
Never log passwords, tokens, cookies, search text, task titles or notes, or a workspace's name or address. Set `LOG_FORMAT=json` to see JSON
lines.

## Docker image

```bash
docker build -t ghcr.io/inanimran/taskboard:latest .
```

`docker compose up -d` then uses your own build.

## Releases

CI checks every push. A tag such as `v0.0.1` publishes the image as `0.0.1`, `0.0` and `latest`.
