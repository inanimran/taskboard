# taskboard CLI

Command-line client for a self-hosted taskboard server. It talks only to the REST API through
`@taskboard/client`.

## Install / run

From the monorepo:

```sh
pnpm install
pnpm --filter @taskboard/cli exec tsx src/main.ts --help
```

The package exposes the `taskboard` binary (`apps/cli/src/main.ts`), runnable directly when `tsx` is
on `PATH` (`PATH="$PWD/apps/cli/node_modules/.bin:$PATH" ./apps/cli/src/main.ts --help`).

## Configuration

Set `TASKBOARD_URL` and `TASKBOARD_TOKEN`, pass `--url` / `--token`, or save them once:

```sh
taskboard login --url http://localhost:4820 --token tb_...
```

`login` verifies the token with `GET /auth/me` and writes
`$XDG_CONFIG_HOME/taskboard/config.json` (default `~/.config/taskboard/config.json`, mode `0600`).
Flags override environment variables, which override the config file.

## Examples

```sh
# Boards (key, name, open count, default/starred markers)
taskboard boards

# List open tasks, filter and search
taskboard ls --board WEB --due week
taskboard ls --status all --q login --label bug

# Create a task (labels are repeatable)
taskboard add "Fix login redirect" --board WEB --stage Doing \
  --priority high --due tomorrow --label bug --label auth --notes "Repro steps..."

# Inspect, edit, move, comment
taskboard show WEB-12
taskboard edit WEB-12 --due 2026-12-30 --notes-file notes.md
taskboard move WEB-12 --stage Done
taskboard comment WEB-12 "Waiting on review"
taskboard comments WEB-12

# Complete, reopen, delete
taskboard done WEB-12 WEB-13
taskboard reopen WEB-12
taskboard rm WEB-12 --yes

# Daily overview
taskboard home
```

Every command supports `--help` and `--json`. Colors appear only on a TTY and respect `NO_COLOR`.
Relative due words (`today`, `tomorrow`, `overdue`, `today`, `week`) use the server's timezone from
`GET /settings`.

Exit codes: `0` success, `1` API or user error (message on stderr), `2` usage error.

## For AI agents

- Use `--json` on every command for raw, machine-readable output.
- Comment on a task as you make progress, and ask the owner a question when you need them.
- `taskboard add "..."` prints just the new identifier (e.g. `WEB-14`), so scripts can capture it.
- `--notes -` and `taskboard comment KEY-N -` read text from stdin for multi-line content.
