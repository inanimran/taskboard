# taskboard

A fast, self-hosted task manager for one person and their AI agents. Boards, lists and a calendar in the
browser; the same tasks over a REST API, an MCP server and a command line tool. One container, one SQLite file.

![A board with an open task](docs/images/board.png)

## Features

- **Boards** with stages, a **list** with custom columns, a **calendar** you can plan in, and a **home** page for the day
- Quick add in plain words: `Pay rent tomorrow 9am !high`
- Subtasks, labels, priorities, reminders, repeating tasks, dependencies and custom properties
- Descriptions in markdown, formatted while you type; mention other tasks with `@`
- **Made for working with agents:** they read and edit the same tasks as you, under their own name. Home shows what they
  changed and the questions they are waiting on, and one key copies a task as a prompt for any agent
- Keyboard first: `Ctrl+K` for everything, `?` for all shortcuts
- Undo, a full history of every change, and a trash you can restore from
- Safe against power cuts: every change is on disk before it is confirmed, with daily backups built in

| Home: the day, reminders and what agents changed | List: nested subtasks and custom columns |
| ------------------------------------------------ | ---------------------------------------- |
| ![Home](docs/images/home.png)                    | ![List](docs/images/list.png)            |

## Install

Needs Docker with Compose.

```bash
cp .env.example .env      # set TZ (APP_NAME optional)
mkdir -p data             # must be writable by user id 1000
docker compose up -d --build
```

Open `http://<your-server>:4820` and create your account with the setup code from
`docker compose logs taskboard`. `TASKBOARD_USERNAME` and `TASKBOARD_PASSWORD` in `.env` still create the
first account on first boot without the setup page, for automated installs; set both or neither. Change
the password later in Settings. If you forget it, reset it with
`docker compose exec taskboard node /app/user.mjs`.

To use another port, change the host side of the port mapping in `compose.yaml` (for example `"8080:4820"`);
the container listens on 4820.

taskboard is made for a home network or a VPN such as Tailscale. To put it on the internet, use a reverse
proxy with HTTPS and set `TRUST_PROXY` and `SECURE_COOKIES` in `.env`; see
[apps/server/README.md](apps/server/README.md) for reverse proxies, TLS and resetting a forgotten password.

## Agents (MCP)

Create an API token in Settings, then add the server to your agent:

```json
{
  "mcpServers": {
    "taskboard": {
      "type": "http",
      "url": "http://<your-server>:4820/mcp",
      "headers": { "Authorization": "Bearer <your-api-token>" }
    }
  }
}
```

## Command line

From a checkout of this repo, after `pnpm install`:

```bash
pnpm --filter @taskboard/cli start login --url http://<your-server>:4820 --token <your-api-token>
pnpm --filter @taskboard/cli start add "Write release notes" --due tomorrow --priority high
pnpm --filter @taskboard/cli start home
```

Every command takes `--json` for scripts and `--help` for its options.

## Backup and restore

The server writes a backup to `data/backups` every day and keeps the last 30. If the machine was off, it
catches up after the next start. Copy that folder to another machine now and then.

```bash
./scripts/backup.sh                    # extra backup, now, into ./backups
./scripts/restore.sh <backup.db.gz>    # checks the backup, keeps the current database, then swaps it in
```

## Development

Needs Node 24 and pnpm.

```bash
pnpm install
TASKBOARD_USERNAME=test TASKBOARD_PASSWORD=password pnpm --filter @taskboard/server dev   # API on 4820
pnpm --filter @taskboard/web dev                                                         # web UI on 4830
pnpm typecheck && pnpm lint && pnpm test
```

| Folder            | What it holds                           |
| ----------------- | --------------------------------------- |
| `packages/core`   | Database, migrations and all task logic |
| `packages/client` | Typed client for the REST API           |
| `apps/server`     | REST API, live updates and MCP (Hono)   |
| `apps/web`        | Web app (React, Vite, Tailwind)         |
| `apps/cli`        | Command line tool                       |

See [docs/DESIGN.md](docs/DESIGN.md) for the design rules and [docs/PROPERTIES.md](docs/PROPERTIES.md) for the
custom properties API.

## License

[MIT](LICENSE)
