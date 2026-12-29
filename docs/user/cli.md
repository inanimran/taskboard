# Command line

The `taskboard` command works with your server from a terminal or a script. For now it runs from a copy of this
repository, with Node 26 and pnpm:

```bash
git clone https://github.com/inanimran/taskboard.git && cd taskboard
pnpm install
alias taskboard="$PWD/apps/cli/node_modules/.bin/tsx $PWD/apps/cli/src/main.ts"
```

Create an API token in Settings, then sign in once:

```bash
taskboard login --url http://<your-server>:4820 --token <your-token>
```

This saves both in `~/.config/taskboard/config.json`. `TASKBOARD_URL` and `TASKBOARD_TOKEN` work too.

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

`done` with several tasks completes the ones it can. It prints an error for each of the others and then exits
with 1. Without a connection or a valid token it stops at the first one.

People are named by username or `@username`. `me` means the person who owns the API token, and `users` lists people
you can assign. Every command has `--help`.

## In scripts

- `--json` prints the raw data.
- `taskboard add` prints only the new id, for example `WEB-14`.
- `--notes -` and `taskboard comment WEB-12 -` read the text from standard input.
- The exit code is `0` for success, `1` for an error and `2` for wrong usage.
