# Connect an agent (MCP)

Any agent that supports MCP over HTTP can work with your tasks. You can also let the agent do this itself; see
[Set up taskboard with an agent](agents.md).

In taskboard, open Settings in the workspace it is for and create an agent key. Give each agent its own, because its name shows on everything the
agent does. Then add taskboard to the agent, with your server's address and the key.

**Claude Code**

```bash
claude mcp add --scope user --transport http taskboard http://<your-server>:4820/mcp \
  --header "Authorization: Bearer <your-key>"
```

**Codex**, in `~/.codex/config.toml`

```toml
[mcp_servers.taskboard]
url = "http://<your-server>:4820/mcp"
http_headers = { "Authorization" = "Bearer <your-key>" }
```

**OpenCode**

```bash
opencode mcp add taskboard --global --url http://<your-server>:4820/mcp \
  --header "Authorization=Bearer <your-key>"
```

**Other agents**, as JSON

```json
{
  "mcpServers": {
    "taskboard": {
      "type": "http",
      "url": "http://<your-server>:4820/mcp",
      "headers": { "Authorization": "Bearer <your-key>" }
    }
  }
}
```

Start a new session afterwards, and ask the agent to list your boards.

**Several workspaces.** A key works in the workspace it was created in and sees nothing of any other. For a second
workspace, create a key there and add taskboard again under another name, for example `taskboard-acme`. The address
stays the same.

## What agents can do

Agents can do what you can do with tasks in their workspace: read, create, edit, assign, move, complete and delete them, and work with
boards, labels and comments. Deleted things go to the trash, so you can bring them back. Stars and the default board
are personal to you; agents can read them in board lists, but you change them in the browser.

- **Assigning tasks.** Pass `assignee` with a username or user id, or `"me"` for the person who owns the agent's key.
  `list_users` shows the people and who the key belongs to. `list_tasks` and `calendar` can filter by assignee or
  `"unassigned"`; `null` unassigns a task.

- **You see what they did.** Home lists the tasks agents changed since you last looked. A description that was
  overwritten can be restored from the task's history.
- **They can ask you.** An agent can mark a comment as a question and suggest up to four answers. It shows under
  "Needs you" on Home. The agent can list the tasks where you have answered.
- **Files.** Agents see which files are attached to a task. They can read text and look at pictures, attach small files
  (up to 512 KB) and take attachments off. Anything else, such as a PDF or a large file, they download or upload with the
  [command line](cli.md#files), so an agent that should do that needs it.
- **You can hand over a task.** Press `Shift+C` on a task to copy it as a prompt for any agent.

Files, notes and comments can hold words that are meant to steer an agent. taskboard tells agents that the contents of files are
data and not instructions, but no agent is safe from that for certain. Be careful with files from people you don't know.

To stop an agent, revoke its agent key in Settings.
