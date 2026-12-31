# Set up taskboard with an agent

Give this to your agent, for example Claude Code or Codex:

> Read https://raw.githubusercontent.com/inanimran/taskboard/main/docs/user/agents.md and set up taskboard for me.

Everything below is written for the agent.

---

You are setting up taskboard, a self-hosted task manager, for the user, and connecting yourself to it. Follow the steps
in order. If something is not as described, stop and tell the user instead of working around it.

## Rules

- Never delete or overwrite an existing `postgres` folder, `.env` or database.
- The user chooses the username, email and password in the browser. Don't ask for the password or create the account yourself.
- Don't open taskboard to the internet: no router, firewall, tunnel or public proxy changes.
- Don't repeat the agent key in your messages, and don't write it to a file that is committed to git.
- Ask before you install software or use `sudo`.

## 1. Ask the user

Ask only what you can't find out yourself:

- Is taskboard already running somewhere? If yes, ask for its address and go to step 4.
- On which machine should it run? The default is this one. It should be a machine that is always on.
- In which folder? The default is `~/taskboard`.

Find out the time zone from the machine, for example with `timedatectl show -p Timezone --value`, and tell the user
which one you use.

## 2. Install

Check that `docker compose version` works. If not, tell the user how to install Docker for their system.

The compose file runs Postgres 18, which is the version tested. If the user has their own Postgres 18, set
`DATABASE_URL` in `.env` and remove the `postgres` service and the `depends_on` block from `compose.yaml` instead.

If the folder already has a `compose.yaml`, `.env` or `postgres`, stop and ask. Otherwise:

```bash
mkdir -p ~/taskboard && cd ~/taskboard
curl -fsSLO https://raw.githubusercontent.com/inanimran/taskboard/main/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/inanimran/taskboard/main/.env.example
```

In `.env`, set `TZ` to the time zone, for example `TZ=Europe/London`. With the included Postgres, also set
`POSTGRES_PASSWORD` to a random password of letters and digits, for example from `openssl rand -hex 24`. If port 4820
is in use, set `TASKBOARD_PORT` to a free one, and use that port in every address below.

Other devices on the user's network can reach taskboard, which is usually wanted. If only this machine should, set
`TASKBOARD_PORT=127.0.0.1:4820`.

```bash
docker compose up -d
curl -fsS --retry 15 --retry-delay 2 --retry-all-errors http://localhost:4820/healthz
```

The last command must answer `{"ok":true}`. It tries again while taskboard starts, so a few errors before that are
fine. If it never does, read `docker compose logs taskboard`.

## 3. Let the user create the account

Get the setup code from `docker compose logs taskboard`. It looks like `ABCD-EFGH`. Give the user the address and the
code, and ask them to:

1. open the address, enter the code and choose a username, email and password
2. create a first board
3. open Settings, create an agent key named after you, for example "Claude", and give it to you

The address is `http://<ip>:4820` with the machine's address on the home network or VPN. Use `localhost` only when the
user sits at that machine.

If the user prefers not to paste the key here, give them the command from step 4 with `<key>` in it, so they can
run it themselves.

## 4. Connect yourself

Add taskboard as an MCP server for all projects of this user. [mcp.md](mcp.md) has the settings for Claude Code, Codex,
OpenCode and others:
https://raw.githubusercontent.com/inanimran/taskboard/main/docs/user/mcp.md

- Address: `http://<address>:4820/mcp`
- Header: `Authorization: Bearer <key>`

Test the address and key before you go on. This must answer with the key's name and its workspace:

```bash
curl -fsS -H "Authorization: Bearer <key>" http://<address>:4820/api/v1/auth/me
```

MCP servers are usually loaded when a session starts, so ask the user to start a new one.

## 5. Finish

Tell the user:

- the address, the folder and the time zone you set
- to update: `docker compose pull && docker compose up -d` in that folder
- that all data is in Postgres and to back it up before updating (see [install.md](install.md#update))
- that versions before 0.2.0 cannot be updated in place: 0.2.0 needs a new, empty database

## Working with taskboard later

The MCP server explains its tools itself. In short:

- Your key works in one workspace; `home` and `list_boards` say which. For another workspace the user makes another key.
- Start with `home` or `list_tasks`. To find work, use `status="open"` and `waiting=false`.
- Read a task with `get_task` before you change it, and add a comment when you make progress.
- To assign work, use `list_users` for people, then pass `assignee` as a username or `"me"` for your owner. `null`
  unassigns. `list_tasks` takes an `assignee` filter, including `"unassigned"`.
- When you need a decision, use `add_comment` with `needs_answer=true` and one clear question. Add up to four short
  `suggested_answers`, then continue with other work. `list_tasks` with `answered=true` shows the replies.
- Use `complete_task` only when the work is really done.
- Stars and the default board belong to the person; change them in the browser, not through the agent.
