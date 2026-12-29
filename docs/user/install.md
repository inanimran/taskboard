# Install and settings

The [README](../../README.md#install) has the install steps. This page covers everything after that.

taskboard needs Docker with Compose. Postgres 18 comes with `compose.yaml`; that is the version tested.

All settings are in the `.env` file next to `compose.yaml`; [.env.example](../../.env.example) explains each one.
After a change, run `docker compose up -d`.

## Update

All data is in Postgres. Before you update, save a copy:

```bash
docker compose exec postgres pg_dump -U taskboard taskboard > taskboard.sql
```

To update, run:

```bash
docker compose pull && docker compose up -d
```

Versions up to 0.0.7 used SQLite. Coming from 0.0.7 or older, the new `compose.yaml` and `POSTGRES_PASSWORD` in
`.env` are needed, and old data is not carried over. To stay on one version, replace `latest` in `compose.yaml` with a
version number.

## Postgres

`compose.yaml` keeps the database in `./postgres`. To use your own Postgres 18, create a database owned by the taskboard
user, set `DATABASE_URL` in `.env` (for example `postgres://user:password@host:5432/taskboard`) and remove the
`postgres` service and the `depends_on` block from `compose.yaml`.

- Connect directly to Postgres, not through a transaction pooler such as PgBouncer: taskboard holds a lock on its
  database connection.
- Allow at least 12 connections for taskboard.
- taskboard turns on the extensions `pg_trgm` and `btree_gin`, which come with Postgres. Some systems put them in a
  separate package, often named `postgresql-contrib`.
- For TLS, add `?sslmode=` with the mode your server needs (for example `?sslmode=require`) to `DATABASE_URL`.

## Another port

Set `TASKBOARD_PORT` in `.env`. With `TASKBOARD_PORT=127.0.0.1:4820`, only the server itself can reach it, which is
useful behind a reverse proxy.

## Accounts

The first account is the server's owner, and setup makes its first workspace. The setup code for creating it is in the log until the account exists, and changes
with every restart. For automated installs, set `TASKBOARD_USERNAME`, `TASKBOARD_EMAIL` and `TASKBOARD_PASSWORD` in
`.env` before the first start. The server has exactly one owner; the owner can add server admins and members, and
admins can add members. Sign in with a username or an email address. You can change your own username, email and password in
Settings. [People, workspaces and accounts](people.md) covers workspaces, roles, invite and reset links, and turning
accounts off.

If you forgot your password, or need to get back in when no owner or admin can sign in:

```bash
docker compose exec taskboard node /app/user.mjs
```

Pick an account with `--user NAME_OR_EMAIL`; without it the command uses the owner account. Other options are
`--username NAME`, `--email EMAIL`, `--enable` and `--password` (ask for a new password). Without any option it asks
for a new password. The password is always read from the hidden prompt or one line of stdin, never passed as an
argument. Setting a password signs out every browser for that account, and turns a turned-off account back on only with
`--enable`. Agent keys keep working.

## Logs

Logs go to stdout and `docker compose logs taskboard`. `LOG_LEVEL` can be `debug`, `info`, `warn` or `error`
(default `info`). `LOG_FORMAT=text` (default) is for people; `LOG_FORMAT=json` writes one JSON object per line
for a log collector. Each request has an id in the `X-Request-Id` response header and in its log lines; a 5xx
error message ends with `(request <id>)`.

## HTTPS and reverse proxies

taskboard is made for a home network or a VPN such as Tailscale. To reach it from the internet, put it behind a
reverse proxy with HTTPS, such as Caddy, nginx or Traefik, and set in `.env`:

```bash
TRUST_PROXY=1        # number of proxies in front of taskboard
SECURE_COOKIES=true
```

- The proxy must send `X-Forwarded-For` and `X-Forwarded-Proto`.
- Without `TRUST_PROXY`, taskboard sees everyone as one address, so sign-in limits are shared.
- Live updates use a connection that stays open. In nginx, turn off `proxy_buffering` for taskboard.
- If the proxy runs in Docker, remove the port from `compose.yaml` and add taskboard to the proxy's network.
