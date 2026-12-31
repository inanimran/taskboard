# Working on taskboard

A self-hosted task manager for people and their AI agents. [Development](docs/dev/development.md) covers
setup, folders and checks. This file has the rules for people and coding agents who change the code.

## What we aim for

Fast, calm, keyboard first and pleasant to use. taskboard stays small on purpose: a feature needs a
clear daily use, and leaving something out is often the right answer. Open an issue before building
something new.

## Where things go

- All task rules live in `packages/core`. REST, MCP and the CLI only translate; they add no rules.
- Accounts, sessions and API tokens live in `packages/platform`. It never imports `packages/core`.
- `packages/client` is the typed API client for the web app and the CLI. Both use it instead of
  writing their own requests.
- Environment settings are read and checked in `packages/config`.
- Server logs go through `apps/server/src/log.ts`; only that file imports pino.
- Only `packages/core` and `packages/platform` use `packages/database`; apps import it only in tests.
- To change the database, edit the table's file in `packages/database/src/schema` and run
  `pnpm --filter @taskboard/database db:generate`. Never edit a migration that is already on `main`.
- Contents of files go through `packages/core/src/storage`, and only `services/fileStore.ts` stores or removes them.
- Support for several users is planned. Don't add code that makes it harder.

## Before you finish

- `pnpm typecheck && pnpm lint && pnpm test` must pass.
- Try UI changes in a browser: on desktop, at phone width with touch, in light and dark.
- Add tests for new logic and fixed bugs, in the package that owns the logic. Skip tests for
  wording and styling.
- Use a throwaway database for trying things out, never one you care about.

## Rules that are easy to break

- Never lose what someone typed. Text stays in the browser until the server has it.
- Changes show at once. If one fails, it goes back and says so.
- Every change to a task can be undone, and undo leaves newer changes by others alone.
- A write is on disk before it is confirmed. The machine may lose power at any moment.
- Sending the same create request twice must not make two items; see `Idempotency-Key`.
- A file is removed only when no row in `file_refs` names it. Whatever saves a text that people can write links in
  calls `syncFileRefs` in the same transaction.
- Inside `tx`, use only the `ctx` it hands you and await every database call.
- Services reach the database through `ctx.ws`, which keeps every query inside the workspace. Raw SQL names the
  workspace on every table. `ctx.server` is for accounts and their own settings only.
- A role on the server and a role in a workspace never stand in for each other. `packages/platform/src/roles.ts` says
  what each is for. Somebody outside a workspace gets the same answer for it as for one that does not exist.
- A new top-level address of the server or the web app goes into `packages/platform/src/slugs.ts` first.
- Writes run side by side. Inside `tx`, lock first (`services/locks.ts`), then read what you decide on, and
  keep nothing outside it: it runs again when two writes block each other.

## UI

- Read `docs/dev/design.md` before changing a screen. Use its sizes and tokens; don't add new ones.
- `cn` joins class names and does not resolve conflicts between Tailwind classes.
- Use short, plain words, in sentence case.

## Design decisions

These are deliberate. Please don't change them in passing.

- The stage circle is the complete button. Reaching the last stage does not complete a task.
- Dependencies stay within one board, and there is no separate "blocked" state.
- Home and List rows look different because they serve different jobs.

## Commits

Small commits that each build and pass the checks. Start with what changes for the user, in plain
words, then a sentence or two on why.
