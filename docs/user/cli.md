# Command line

The `taskboard` command works with your server from a terminal or a script. For now it runs from a copy of this
repository, with Node 26 and pnpm:

```bash
git clone https://github.com/inanimran/taskboard.git && cd taskboard
pnpm install
alias taskboard="$PWD/apps/cli/node_modules/.bin/tsx $PWD/apps/cli/src/main.ts"
```

Create an agent key in Settings, in the workspace it is for, then sign in once. It asks for the key, so the key stays out of your shell history:

```bash
taskboard login --url http://<your-server>:4820
```

From a password manager, pipe it in: `pass show taskboard | taskboard login --url …`. The address and the key are saved
in `~/.config/taskboard/config.json`, which only you can read. If that file is a link, what it leads to keeps its rights,
and you are told when others can read it. `taskboard login` and `taskboard workspaces use` write a new file, so they
replace a link with a normal file that only you can read; what the link led to stays as it was.

## Several workspaces

A key is for one workspace. To use another one, create a key there and sign in again; each is saved under the
workspace's address.

```bash
taskboard workspaces                  # the saved ones; * marks the one commands use
taskboard workspaces use acme         # use this one from now on
taskboard -w personal home            # use another one just this once
```

`TASKBOARD_WORKSPACE=personal` does the same as `-w` for a whole shell. When two servers have a workspace with the same
address, give one another name: `taskboard login --url … --name home`. If a name is already saved for another workspace,
`taskboard login` asks before it replaces that. In a script it stops instead; pass `--replace` to go ahead.

## Examples

```bash
taskboard home                                   # what is due
taskboard boards
taskboard ls --board WEB --due week
taskboard ls --status all --q login --label bug

taskboard add "Fix login redirect" --board WEB --priority high --due friday --label bug --assignee alice
taskboard show WEB-12
taskboard edit WEB-12 --due 2026-12-30
taskboard edit WEB-12 --assignee me
taskboard edit WEB-12 --assignee none
taskboard ls --assignee unassigned
taskboard users --all
taskboard move WEB-12 --stage Done
taskboard comment WEB-12 "Waiting on review"

taskboard done WEB-12 WEB-13
taskboard reopen WEB-12
taskboard rm WEB-12 --yes
```

## Files

```bash
taskboard attach WEB-12 plan.pdf photo.jpg       # attach files to a task
git diff | taskboard attach WEB-12 - --name changes.diff
taskboard attach WEB-12 chart.png --inline       # only print a link, for notes or a comment
taskboard files WEB-12                           # attached files, and those linked in texts
taskboard files get <file-id>                    # save it here under its own name
taskboard files get <file-id> -o backup/ --force
taskboard files get <file-id> -o - | less
taskboard files rm <attachment-id>               # goes to the trash
```

What comes from a pipe is first written to your temporary folder (`TMPDIR`), so whatever makes it may take its time.
Files can be of any size the server takes. Four are sent at a time. They are listed on the task in the
order you typed them. When one fails, the others still go, and the exit code is 1. A download gets its name only when all of it is there, and never replaces a file without `--force`.

## Good to know

`done` with several tasks completes the ones it can. It prints an error for each of the others and then exits
with 1. Without a connection or a valid key it stops at the first one.

People are named by username or `@username`. `me` means the person who owns the agent key, and `users` lists people
you can assign. Every command has `--help`.

## In scripts

- `TASKBOARD_URL` and `TASKBOARD_TOKEN` together are enough; nothing has to be saved. The key alone is an error, so it
  never goes to another server. It says which workspace it is for; add `-w <address>` to stop with an error when it is
  for another one.
- `--json` prints the raw data. Without it, control characters in what people wrote are replaced, so that nothing can
  take over your terminal.
- `taskboard add` prints only the new id, for example `WEB-14`.
- `--notes -` and `taskboard comment WEB-12 -` read the text from standard input.
- The exit code is `0` for success, `1` for an error and `2` for wrong usage.
