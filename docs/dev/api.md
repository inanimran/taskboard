# The API

All addresses start with `/api/v1`. `packages/client` has a function for each; use it instead of writing requests.

## Where things are

| Address | What | Who |
| --- | --- | --- |
| `/auth/…` | setup, sign-in, links, one's own username, email and password | anybody, or the person themselves |
| `/settings` | one's own time zone and time format | the person; a key may read them |
| `/workspaces` | the workspaces one is in | the person; a key gets the one it is for |
| `/workspaces/:workspace/…` | everything in one workspace | its members, and keys for it |
| `/files/:id` | the contents of a file | members of the workspace it is in, and keys for it |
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
ask. `formerSlugs` are addresses the workspace had before. The API answers 404 for them; the web app leads members on to
the new address. No other workspace can take one, and the refusal does not say whose it is or was.

`GET /workspaces/:workspace/members` lists people who left with open tasks too, marked `former`, and a task's `assignee`
is then marked `removed`. Everything in the workspace, the history too, names them as they were called when they left. An id
of somebody who was never in it has no name (`services/names.ts`). A link into an archived workspace is still found by `/auth/link`, marked `archived`, but cannot
be used until the workspace is back.

A workspace whose owner is turned off gets a new one through `/server/workspaces/:id/owner`. `owner-candidates` lists
its enabled members. When there is no other one left, the server's owner gets every enabled account (`member: false`)
and an admin gets nothing: giving a workspace to somebody who is not in it is up to the server's owner.

## When access ends during a request

A request can arrive slowly, so being let in at its start says little about its end.

- `apps/server/src/body.ts` reads the whole body before the routes run, and then the sign-in is checked again. A body has
  30 seconds, or 10 without a sign-in, where it may also be 64 KB at most. After that the answer is 408 or 413 and the
  connection ends. Without a valid session or key the answer is 401 before anything is read.
- Every write checks in its transaction that the account, the membership, the key and the workspace still allow it
  (`accessLocks.ts` in `packages/platform`). Writes hold a shared lock for that and never wait for each other. A removal, a
  lower role, turning an account off, stopping a key and archiving take it alone: writes that already run finish first, and
  later ones are refused. A new way to end access has to call `lockAccessChange` before any other lock.
- A read that had started may finish.

An upload is read as it arrives and may take hours. It ends when nothing arrives for 60 seconds, and the sign-in is
checked again once all of it is here.

## Files

`GET /auth/me` says under `files` whether uploads are on (`enabled`), how large one may be, and whether files that are there
can be read (`canOpen`), which can be so without uploads.

`POST /workspaces/:workspace/tasks/:id/files` takes the file itself as the body, not a form, with its name
percent-encoded in `X-Filename`. The answer is `{ file, attachment }`. With `?attach=false` the file is not attached to the
task, for a link in a text: `/api/v1/files/<id>`, the same in every workspace. A file nothing uses is removed after 30 days, or
7 days after its last use. Notes, comments, attachments and the trash count as use.

- The server looks at the contents to find out what a file is. The name and the `Content-Type` that came with it do not count.
- `file.hasPreview` says that `?preview=true` gives a small WebP. PNG, JPEG, WebP, GIF and AVIF get one, up to 50 MB and 60
  million pixels (16 for AVIF).
- `GET /files/:id?info=true` answers with what `file` holds and its `workspaceId`, without the contents. Like the contents, it answers 404 to
  whoever may not see the file, the same as for one that does not exist.
- Only those five are shown inside the browser. Everything else, such as SVG, HTML and PDF, is only saved; `?download=true`
  does the same for a picture. There are no range requests.
- One person or key can send 4 files at once; more answer 429 `busy`. A file or a workspace that gets too large answers 413
  `too_large`, a full disk 507 `storage_full`.
- Send a `Content-Length`. Without one, a file going to S3 can have 156 GB at most, and only 16 such uploads run at once.
- With an `Idempotency-Key`, the same upload again gives the file it made. While the first try still runs, the second one takes
  its place, and the first ends with 409.
- An upload that is refused is answered at once, and the server then reads on for a moment, so that the answer gets through.
  A server that keeps no files answers 409 `files_off`.

`POST /tasks/:id/attachments` attaches a file that is here already. `DELETE /attachments/:id` moves an attachment to the trash,
which leaves links in texts alone, and `POST /attachments/:id/restore` brings it back.

## Caching

Every answer but the contents of a file is `no-store`: signing out cannot empty the browser's own cache, and the next person there could read it.
Answers still have an `ETag`, for a client that keeps them itself. Page cursors, ids and ETags never hold a number that
all workspaces count together, such as `seq`; that would show how busy the others are.

Files are the exception. They are too large to send again each time, so they are `private, no-cache`: the browser may keep
one, but asks before each use, and the answer is 404 for somebody who may not see it any more. An answer that ends the session
of this browser (signing out, another password, signing in as somebody else) carries `Clear-Site-Data: "cache"`, which
empties its cache. What remains: browsers follow that only over HTTPS and on `localhost`, and nothing reaches a browser whose session
ended elsewhere, by a removal, a new password on another device or simply with time. Files it had opened then stay on its
disk until the cache drops them. taskboard no longer shows them there, but somebody with access to the computer can find them.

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

`PATCH /tasks/:id` takes `addLabelIds` and `removeLabelIds` to change only those labels, keeping labels that others add or
remove meanwhile. `labelIds` still replaces the whole list. When both are sent, `labelIds` applies first, additions beside
it are ignored, and removals apply last; a label in both `addLabelIds` and `removeLabelIds` is removed.

## Undoing a completion

`POST /tasks/:id/reopen` with `undoCompletion` takes back the next repeat that the completion made, with its subtasks. They
are gone for good: not in the trash, with no history, and pages hear of it as `deleted`. When somebody changed the repeat
since, a subtask left it, or another task's history names it, the answer is 409 and nothing happens. A repeat that an earlier completion made
stays where it is. Undoing a bulk completion does the same, but keeps a changed repeat and
reports `nextTaskId` as skipped. Completing the task again makes a new repeat with a new number.

`POST /tasks/:id/complete` takes no `Idempotency-Key` and needs none: a task that is done stays as it is.

## The trash

`GET /trash` says where each item belongs: `boardName` for everything but boards, `identifier` for a task or for the task a
comment or an attachment is on, and `taskTitle` for a comment or an attachment. They are `null` where they do not apply. The names are there also when the
board or task is in the trash itself.

## Whether an account exists

Nobody may find out from outside who has an account here. Sign-in limits count by what was typed: 5 wrong passwords for one
name from one address and 20 from all addresses, in 15 minutes, whether or not there is such an account. A username and an
email are counted apart, since a shared limit would show that they belong together. Unknown and foreign ids get the same answer, and a taken
username or email is refused without saying which. Each link and each account has 10 such refusals an hour of its own, so
nobody's tries count against somebody else. There is no limit for all of them together: every account made through a link
has its own 10 an hour from then on, so somebody who makes many accounts can try more. What slows that down is the number
of links: each makes one account at most, and a person can make 50 in 24 hours, with at most 20 open in one workspace.
The refusals are counted in memory, so a restart forgets them. Only the server's owner and admins are told exactly what
is taken.
