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

## The web app and workspaces

The address alone says which workspace a tab shows: everything in one is below `/<slug>/…`, and `WorkspaceRoute` turns
the address into a workspace, a new address, an archived one, a lost one or "There is no page here".

- `api/scope.ts` gives every person and workspace a scope with its own API client and its own query client. `useQueryClient()`
  below a workspace is that one, and `apiOf(qc)` sends to it, so a late answer always lands where it was asked for.
- `api/client.ts` holds what is outside all workspaces: who is signed in, accounts, and the list of workspaces.
- Whatever is kept in the browser is filed under `scope.key`: drafts, failed adds, recent tasks, the saved copy in
  IndexedDB. Toasts and Undo have a store per workspace; `useAccountToast` is for news about workspaces themselves.
- When a workspace is lost its scope is marked `lost`: it sends nothing more and gives no answers, and
  `lib/unsavedTexts.ts` collects what was not saved. A field whose text is stored nowhere else calls `useTypedText`.
- `useWorkspaceRole` is the role in the workspace, `useServerRole` the one on the server.

## Many writes at once

Writes take turns for a limited number of database connections (`packages/core/src/writeSlots.ts`). A workspace
that writes alone may use all of them. Once others write too, and for 10 seconds after, each leaves two for them, and when
several wait they are served one after the other. So a busy workspace holds up a quiet one for one write at most, not for
its whole queue. Reads have no such limit.

## Files

`FileStore` in `packages/core` stores and removes contents, in a folder or a bucket (`src/storage`). An upload writes a
`pending` row, stores the contents without holding a lock or a database connection, and makes the row `ready` in a second
transaction. Whatever goes wrong in between leaves a row that the clean-up finds, never contents that no row knows of.

Each use of a file is a row in `file_refs`: an attachment, or a link in notes or in a comment. The hourly clean-up locks a file
first and then looks for uses, and whoever adds a use locks the file too, so one of them always sees the other. A text may
name a file that is still arriving: the use is written at once, and goes again if the upload fails.
An archived workspace keeps all its files and rows; only the contents that a broken upload left there are removed.

To try it, start the server with `FILE_STORAGE=local` and `FILES_DIR` set to an empty folder.

## Checks

```bash
pnpm typecheck && pnpm lint && pnpm test
```

A test for two writes at the same moment uses `packages/core/src/raceTesting.ts`: it holds one open until Postgres says that
the other waits for it. Take the lock out once to see that the test fails.

Tests use the Postgres from `compose.dev.yaml`, or `TEST_DATABASE_URL` if set. Start it first. Each test creates its
own `tb_test_` database and removes it afterwards.

## Logging

The server logs with `log` from `apps/server/src/log.ts`; that is the only file that imports pino. Use the
fixed fields (`requestId`, `actor`, `userId`, `method`, `path`, `status`, `ms`, `tool`, `ok`, `ip`, `reason`, `err`,
`component`, `workspaceId`). Messages are fixed words and values go in fields; settings paths at startup are the exception.
Never log passwords, tokens, cookies, search text, task titles or notes, or a workspace's name or address. Paths are cut after 300 characters. Set `LOG_FORMAT=json` to see JSON
lines.

## Docker image

```bash
docker build -t ghcr.io/inanimran/taskboard:latest .
```

`docker compose up -d` then uses your own build.

## Releases

CI checks every push. A tag such as `v0.0.1` publishes the image as `0.0.1`, `0.0` and `latest`.
