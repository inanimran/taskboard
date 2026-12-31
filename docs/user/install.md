# Install and settings

The [README](../../README.md#install) has the install steps. This page covers everything after that.

taskboard needs Docker with Compose. Postgres 18 comes with `compose.yaml`; that is the version tested.

All settings are in the `.env` file next to `compose.yaml`; [.env.example](../../.env.example) explains each one.
After a change, run `docker compose up -d`.

## Update

Everything is in Postgres and, for uploaded files, in the volume `files`. Before you update, save a copy of both. Copy the
database first: files stay for a week after their last use, so a copy made a little later has all that the database names.

```bash
docker compose exec postgres pg_dump -U taskboard taskboard > taskboard.sql
docker compose cp taskboard:/data/files ./files-backup
```

To update, run:

```bash
docker compose pull && docker compose up -d
```

Data from before 0.2.0 is not carried over. 0.2.0 needs a new, empty database and the new `compose.yaml`; on a 0.1
database with data it does not start and changes nothing. To stay on one version, replace `latest` in `compose.yaml` with
a version number.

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

## Files

People can add files to tasks, notes and comments. `compose.yaml` keeps them in a volume called `files`.

To keep them in a folder of your own, make the folder, give it to the user the server runs as, and write its path instead of
`files` in `compose.yaml`:

```bash
mkdir files && sudo chown 1000:1000 files
```

```yaml
    volumes:
      - ./files:/data/files
```

taskboard does not start when it cannot write there, and the log says what is wrong. If your `compose.yaml` is from before
files were added, get the new one, or files stay off. `FILE_STORAGE=` in `.env` turns them off as well; files that are there
already can still be opened.

**S3.** To keep files in an S3 bucket, or another service that works the same way, set in `.env`:

```bash
FILE_STORAGE=s3
S3_BUCKET=taskboard
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
S3_ENDPOINT=https://s3.example.com   # not for Amazon; there, set S3_REGION
```

Keep the bucket private: taskboard checks who may open a file and passes it on. A rule on the bucket that removes unfinished
uploads after a few days is a good idea, for the case that the server stops in the middle of one. Files are not moved when
you change `FILE_STORAGE`. Those from before stay where they are and can be opened as long as that place is still set up.

**Limits.** There are none unless you set them: `MAX_FILE_SIZE_MB` for one file, `WORKSPACE_STORAGE_MB` for all files of a
workspace. Previews of pictures do not count. When the disk is full, uploads are refused and everything else goes on, except
that Postgres needs room too: on a small disk, set a limit or give files a disk of their own.

A file is stored as it was sent. A photo keeps what the camera wrote into it, such as where it was taken; only its small
preview does not. There is no virus scan.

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
- A proxy has a size limit and a time limit of its own for uploads. In nginx, which allows 1 MB unless you change it:

  ```nginx
  client_max_body_size 0;          # no limit here; or the same as MAX_FILE_SIZE_MB
  proxy_request_buffering off;     # pass a file on as it arrives, instead of keeping all of it first
  proxy_buffering off;
  proxy_read_timeout 1h;
  proxy_send_timeout 1h;
  ```

  Some services in front of a server have a limit that you cannot change.
- If the proxy runs in Docker, remove the port from `compose.yaml` and add taskboard to the proxy's network.
