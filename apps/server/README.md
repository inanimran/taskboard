# taskboard server

## Connecting an agent (MCP)

taskboard exposes a stateless MCP endpoint at `/mcp` (streamable HTTP). It accepts API tokens only:
create one in Settings → API tokens and pass it as a bearer token.

Claude Code:

```sh
claude mcp add --transport http taskboard http://HOST:4820/mcp --header "Authorization: Bearer tb_..."
```

Generic MCP client JSON config:

```json
{
  "mcpServers": {
    "taskboard": {
      "type": "http",
      "url": "http://HOST:4820/mcp",
      "headers": {
        "Authorization": "Bearer tb_..."
      }
    }
  }
}
```

## Web UI, cookies and reverse proxies

The web UI and API must be served same-site. The session cookie is `SameSite=Lax`, so a UI on a
different site (for example `http://localhost:5173` calling a different host) will not send cookies
on API requests. `CORS_ORIGIN` helps for a UI on a same-site subdomain (for example `app.example.com`
calling `api.example.com`), not for cross-site deployments. In development, proxy `/api` through the
web dev server instead.

Set `TRUST_PROXY` to the number of reverse proxies in front of the server (default `0` = use the
socket address; `true` or `1` means one hop). With a hop count greater than zero the login throttle
reads the client address from the right side of `X-Forwarded-For` that many hops in, ignores
client-supplied entries further left, and sets `Secure` on cookies when `X-Forwarded-Proto: https`
is received. Set `SECURE_COOKIES=true` to force `Secure` cookies without a proxy.

## Creating and resetting the account

`setUserCredentials` is exposed through a small CLI that operates on the database in `DATA_DIR`.
In the Docker image it is `/app/user.mjs`:

```sh
docker compose exec taskboard node /app/user.mjs
# rename while resetting:
docker compose exec taskboard node /app/user.mjs --username new-name
# create the account when none exists yet:
docker compose exec taskboard node /app/user.mjs --username new-name
# from stdin instead of a terminal:
printf '%s\n' 'new password' | docker compose exec -T taskboard node /app/user.mjs
```

Without `--username`, running it with no account says that an account does not exist and to pass
`--username` to create it.

From a checkout:

```sh
DATA_DIR=./data pnpm --filter @taskboard/server user:set --username new-name
```

It prompts for the new password without echo when stdin is a terminal; otherwise it reads one line
from stdin (for example an env var or secret manager piped in). Changing the password ends all
existing sessions; API tokens stay valid.

## Self-hosting

The Docker image serves the built web UI and the API from the same origin.

```sh
cp .env.example .env   # set TZ (APP_NAME optional)
mkdir -p data          # writable by the container user (uid 1000)
docker compose up -d --build
```

Open `http://HOST:4820` and create your account with the setup code from
`docker compose logs taskboard`. `TASKBOARD_USERNAME` and `TASKBOARD_PASSWORD` still create the first
account on first boot for automated installs; set both or neither (one alone stops the server with a
message). All server settings are environment variables; see
[`.env.example`](../../.env.example) for every option (`TASKBOARD_USERNAME`,
`TASKBOARD_PASSWORD`, `TZ`, `TRUST_PROXY`, `SECURE_COOKIES`, `CORS_ORIGIN`, `WEB_DIST`,
`MIGRATIONS_DIR`, `PORT`, `HOST`, `DATA_DIR`, `BACKUP_INTERVAL_HOURS`, `BACKUP_KEEP`,
`TASKBOARD_SCRYPT_COST`).

## Power loss

SQLite runs in WAL mode with `synchronous=FULL`, so a successful HTTP write is committed to disk
before the response and survives a sudden power cut (not just a process crash).

On startup, if `DATA_DIR/taskboard.db` already exists, the server runs `PRAGMA quick_check` before
opening it for writing or running migrations. If the check fails it modifies and deletes nothing,
does not restore automatically, logs the database path, the backups directory with its newest
backup and the restore command, waits 30 seconds (so Docker does not restart-loop tightly), and
exits. Restore a backup with `scripts/restore.sh`.

The server also makes its own backups in `DATA_DIR/backups` (inside the container, under the
`./data` volume): shortly after start and then hourly, it writes
`taskboard-YYYYmmdd-HHMMSS.db.gz` when the newest backup is older than `BACKUP_INTERVAL_HOURS`
(default `24`; `0` disables built-in backups) and keeps the newest `BACKUP_KEEP` (default `30`).
Each backup is an online SQLite copy verified with `quick_check`, gzip-compressed with async
streams to a temporary file, fsynced, renamed, and the directory fsynced, so a power cut cannot
leave a half-written file under a real backup name. Files are mode `0600`; leftover temporary
files from an interrupted run are removed at the next start; a failed backup is logged and retried
at the next hourly check without deleting older backups. Only files matching the exact
`taskboard-YYYYmmdd-HHMMSS.db.gz` pattern are pruned.

`scripts/backup.sh` remains the way to copy backups off the machine (for example with
`BACKUP_REMOTE=user@host:path`). Its default `BACKUP_DIR` is `./backups` on the host, separate
from the built-in `DATA_DIR/backups`; both use the same naming and gzip format, so
`scripts/restore.sh` accepts either. A backup on the same disk as the database does not protect
against disk failure or loss of the machine, so keep an off-site copy with `scripts/backup.sh` and
`BACKUP_REMOTE`.

Behind one reverse proxy (nginx/Caddy) over HTTPS, set `TRUST_PROXY=1`, keep the web UI
same-origin (the default, so cookies and SSE work), and remove the published port in
`compose.yaml` in favor of the proxy's Docker network. `SECURE_COOKIES=true` forces Secure
cookies even without a proxy. A separately hosted UI on a same-site subdomain needs
`CORS_ORIGIN`; cross-site hosting will not send the `SameSite=Lax` session cookie.

Backups (online, gzip, keep 30 by default; set `BACKUP_REMOTE=user@host:path` for an off-site
copy):

```sh
scripts/backup.sh
scripts/restore.sh backups/taskboard-YYYYmmdd-HHMMSS.db.gz
```

`backup.sh` uses `sqlite3` when available, otherwise runs `node /app/backup.mjs` inside the
container; it flushes the compressed file before renaming it into place. `restore.sh` checks
`PRAGMA integrity_check` and the taskboard tables, stops the container, keeps the old database as
`taskboard.db.pre-restore-YYYYmmdd-HHMMSS`, swaps the backup in, and starts the container again.
The server's built-in backups (see Power loss above) can also be passed to `restore.sh`.
Upgrading is `git pull && docker compose up -d --build`: pending database migrations run
automatically at server startup.
