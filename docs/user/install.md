# Install and settings

The [README](../../README.md#install) has the install steps. This page covers everything after that.

All settings are in the `.env` file next to `compose.yaml`; [.env.example](../../.env.example) explains each one.
After a change, run `docker compose up -d`.

## Update

```bash
docker compose pull && docker compose up -d
```

If the new version changes the database, it makes a backup first. To stay on one version, replace `latest` in
`compose.yaml` with a version number.

## The data folder

`data` holds the database and the backups. It must be writable by user id 1000. If taskboard reports that it cannot
write there, run `sudo chown -R 1000:1000 data`.

## Another port

Set `TASKBOARD_PORT` in `.env`. With `TASKBOARD_PORT=127.0.0.1:4820`, only the server itself can reach it, which is
useful behind a reverse proxy.

## Accounts

There is one account. The setup code for creating it is in the log until the account exists, and changes with every
restart. For automated installs, set `TASKBOARD_USERNAME` and `TASKBOARD_PASSWORD` in `.env` before the first start.

You can change your username and password in Settings. If you forgot your password, set a new one:

```bash
docker compose exec taskboard node /app/user.mjs
```

This signs out every browser. API tokens keep working.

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
- Live updates use a connection that stays open. In nginx, turn off `proxy_buffering` for taskboard.
- If the proxy runs in Docker, remove the port from `compose.yaml` and add taskboard to the proxy's network.
