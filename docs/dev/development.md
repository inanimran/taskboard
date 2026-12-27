# Development

You need Node 26 and pnpm.

```bash
pnpm install
pnpm --filter @taskboard/server dev     # API on 4820
pnpm --filter @taskboard/frontend dev   # web app on 4830
```

The server prints a setup code for your first account. To skip that, set `TASKBOARD_USERNAME` and
`TASKBOARD_PASSWORD` before the command. The database is in `apps/server/data`; set `DATA_DIR` to use another folder.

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

## Logging

The server logs with `log` from `apps/server/src/log.ts`; that is the only file that imports pino. Use the
fixed fields (`requestId`, `actor`, `method`, `path`, `status`, `ms`, `tool`, `ok`, `ip`, `reason`, `err`,
`component`). Messages are fixed words and values go in fields; settings paths at startup are the exception.
Never log passwords, tokens, cookies, search text, task titles or notes. Set `LOG_FORMAT=json` to see JSON
lines.

## Docker image

```bash
docker build -t ghcr.io/inanimran/taskboard:latest .
```

`docker compose up -d` then uses your own build.

## Releases

CI checks every push. A tag such as `v0.0.1` publishes the image as `0.0.1`, `0.0` and `latest`.
