# The API

All addresses start with `/api/v1`. `packages/client` has a function for each; use it instead of writing requests.

## Where things are

| Address | What | Who |
| --- | --- | --- |
| `/auth/…` | setup, sign-in, links, one's own username, email and password | anybody, or the person themselves |
| `/settings` | one's own time zone and time format | the person; a key may read them |
| `/workspaces` | the workspaces one is in | the person; a key gets the one it is for |
| `/workspaces/:workspace/…` | everything in one workspace | its members, and keys for it |
| `/server/…` | accounts, password links, and which workspaces there are | the server's owner and admins |

`:workspace` is the workspace's address (`acme`) or its id. A key may also write `_self`, which is whichever workspace it
is for, so it can start without asking. The middleware in `apps/server/src/auth.ts` finds the workspace together with
the sign-in, in one query, and makes the `ctx` for it.

## Answers about a workspace

| Who asks | Answer |
| --- | --- |
| nobody signed in, or a key that is revoked, whose owner left, or whose workspace is archived | 401 |
| somebody who is not in it, or a key for another one | 404 "Workspace not found", exactly as for one that does not exist |
| a member of an archived one | 409 `workspace_archived`; only `GET`, `/unarchive`, `/archive` and `/leave` still work |
| a member without the right | 403 |

`GET /auth/me` and `GET /workspaces` list archived ones too, with `archivedAt` and `owner`, so the web app can say whom to
ask.

`GET /workspaces/:workspace/members` lists people who left with open tasks too, marked `former`, and a task's `assignee`
is then marked `removed`. A link into an archived workspace is still found by `/auth/link`, marked `archived`, but cannot
be used until the workspace is back.

A workspace whose owner is turned off gets a new one through `/server/workspaces/:id/owner`. `owner-candidates` lists
its enabled members. When there is no other one left, the server's owner gets every enabled account (`member: false`)
and an admin gets nothing: giving a workspace to somebody who is not in it is up to the server's owner.

## Live events

`GET /workspaces/:workspace/events` is one stream for one workspace. It carries ids, never contents:

- `{ entity, id, boardId, action }` for a change to something in the workspace
- `{ type: "reminder", task }` for a reminder, only to the person it is for
- `{ entity: "workspace", id, action }` about the person's own workspaces, whichever one the stream is for:
  `joined`, `left`, `updated` (their role, or its name, address or archived state) and `owner` (it has a new owner)
- `{ entity: "user", id, action: "updated" }` when their own account changed

So a tab needs one stream, for the workspace it shows. On `workspace` events and on `user` events with its own id it asks
`GET /auth/me` again. When a person loses access the server ends the stream. Trying again answers 401, 404 or 409; the
client then reports `closed` and stops, and `GET /auth/me` says what is left. Somebody who is in no workspace has no
stream.

`EventHub.publish` takes who may hear of an event. Name the workspaces or the people; without either nobody does.

## Creating things twice

Send an `Idempotency-Key` with a create. Keys count per person or agent key, and per workspace; those for `/server/…` are
kept apart. The same key with the same request gives the first result again. For links, whose secret is shown only
once, it replaces the first link.

## Changing what somebody else may have changed

`PATCH /tasks/:id` takes `expected`: what the fields held that the change started from. When one of them holds something
else by now, and not what the change wants either, nothing is changed and the answer is 409 `stale_write` with the task as
it is. It works for the title, notes, priority, dates, board, stage, assignee and labels.

## Whether an account exists

Nobody may find out from outside who has an account here. Unknown and foreign ids get the same answer, and a taken
username or email is refused without saying which. Each link and each account has 10 such refusals an hour of its own, so
nobody's tries count against somebody else. There is no limit for all of them together: every account made through a link
has its own 10 an hour from then on, so somebody who makes many accounts can try more. What slows that down is the number
of links: each makes one account at most, and a person can make 50 in 24 hours, with at most 20 open in one workspace.
The refusals are counted in memory, so a restart forgets them. Only the server's owner and admins are told exactly what
is taken.
