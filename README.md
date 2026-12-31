<p align="center">
  <img src="docs/images/logo.svg" width="72" height="72" alt="taskboard logo">
</p>

<h1 align="center">taskboard</h1>

<p align="center">The self-hosted task manager for you and your AI agents.</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> ·
  <a href="docs/user/mcp.md">Connect an agent</a> ·
  <a href="docs/README.md">Docs</a>
</p>

<p align="center">
  <img src="docs/images/hero.png" width="100%" alt="A board with a card being moved, and a question from an agent with answers to pick">
</p>

taskboard keeps your tasks in one place, on your own server. You use it in the browser. Your agents use the same
tasks over MCP, and ask you when they need a decision.

## What you get

- **One list for you and your agents.** Agents read and edit the same tasks as you, under their own name. Home shows
  what they changed.
- **Questions you can answer with one click.** An agent can ask you something and suggest answers. You pick one, or
  write your own.
- **Boards, lists and a calendar.** Stages, subtasks, labels, reminders, repeating tasks, dependencies and your own
  properties.
- **Fast, and made for the keyboard.** `Ctrl+K` finds and does everything, `?` shows all shortcuts.
- **Hard to lose anything.** `Ctrl+Z` undoes, every change is in the history, and deleted tasks wait in the trash.
- **Safe when the power goes.** Every change is saved before it is confirmed.
- **Small.** taskboard runs in one container, with Postgres for the data.

| Home: your day, reminders and questions from agents | List: subtasks and your own columns |
| --------------------------------------------------- | ----------------------------------- |
| ![Home](docs/images/home.png)                       | ![List](docs/images/list.png)       |

## Install

**Let your agent do it.** Paste this into Claude Code, Codex or another agent:

```text
Read https://raw.githubusercontent.com/inanimran/taskboard/main/docs/user/agents.md and set up taskboard for me.
```

**Or do it yourself.** You need Docker with Compose. Postgres 18 comes with the compose file; that is the version
tested.

```bash
mkdir -p taskboard && cd taskboard
curl -fsSLO https://raw.githubusercontent.com/inanimran/taskboard/main/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/inanimran/taskboard/main/.env.example
```

Set your time zone (`TZ`) and `POSTGRES_PASSWORD` (letters and digits, for example from `openssl rand -hex 24`) in
`.env`, then start it:

```bash
docker compose up -d
docker compose logs taskboard     # shows your setup code
```

Open `http://<your-server>:4820`, enter the setup code and choose your username, email and password.

Everything is in Postgres and in the volume `files`; back both up before updating (see [Install and settings](docs/user/install.md#update)). Versions
up to 0.0.7 used SQLite and cannot be upgraded in place.

To update, run `docker compose pull && docker compose up -d`. [Install and settings](docs/user/install.md) covers
your own Postgres, another port, HTTPS and a forgotten password.

taskboard is made for a home network or a VPN such as Tailscale. Don't put it on the internet without HTTPS.

## Connect an agent

Create an agent key in Settings, then add taskboard to your agent. For Claude Code:

```bash
claude mcp add --scope user --transport http taskboard http://<your-server>:4820/mcp \
  --header "Authorization: Bearer <your-key>"
```

[Connect an agent](docs/user/mcp.md) has the settings for Codex, OpenCode and other agents and what they can do.

## Documentation

- [Install and settings](docs/user/install.md)
- [People, workspaces and accounts](docs/user/people.md)
- [Assigning tasks](docs/user/assigning.md)
- [Files](docs/user/files.md)
- [Connect an agent (MCP)](docs/user/mcp.md)
- [Set up taskboard with an agent](docs/user/agents.md)
- [Command line](docs/user/cli.md)

[All docs](docs/README.md) also has the pages for working on the code.

## Contributing

Small fixes are welcome. Please open an issue before building something new. [Development](docs/dev/development.md)
shows how to run taskboard from source, and [AGENTS.md](AGENTS.md) has the rules for people and coding agents.

## License

Copyright (c) 2026 Inan. Licensed under the [GNU Affero General Public License v3.0](LICENSE).

You can use, change and host taskboard freely. If you share a changed version, or let others use one over a network,
you have to give them its source code under the same license.
