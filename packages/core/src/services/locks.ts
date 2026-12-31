import { createHash } from "node:crypto";
import { dbErrorCode } from "@taskboard/database";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { or, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { type Ctx, StartOver, txLocks } from "../ctx";
import { type Board, requireBoard, resolveBoardId } from "./boards";
import type { TaskRow } from "./shared";
import { resolveTaskId, taskDescendantIds } from "./taskRows";

/**
 * Who waits for whom. Every write locks first and then reads what it decides on, always in this
 * order: the list of boards, boards by id, tasks by id, accounts, the room for files, files by id,
 * everything else. An Idempotency-Key comes before all of them.
 *
 * Whoever writes to a task holds its board's row too, at one of these strengths:
 * - `share`: edits, moves inside the board, comments. Any number of them run side by side.
 * - `change`: new tasks, parents, dependencies, moves to another board, restores, and the stages,
 *   labels and properties themselves. One at a time per board, next to any number of `share`.
 * - `exclusive`: whatever must not meet an edit, such as archiving a board or deleting a stage.
 *   Nobody else writes to the board meanwhile, so its tasks need no lock of their own.
 *
 * Only the first statement that locks boards, and the first that locks tasks, may wait. Waiting for
 * more while holding some is how two writes block each other, so a later one that would have to wait
 * starts the transaction over instead, and then the first statement asks for everything at once.
 */
export type BoardLock = "share" | "change" | "exclusive";

const STRENGTH = { share: "key share", change: "no key update", exclusive: "update" } as const;

const B = schema.boards;
const A = schema.tasks;

/** Takes a lock on a name instead of a row, within the workspace, until the transaction ends. */
async function lockName(ctx: Ctx, ...name: string[]): Promise<void> {
  await ctx.ws.execute((workspaceId) => {
    const digest = createHash("sha256")
      .update([workspaceId, ...name].join("\n"))
      .digest();
    return sql`select pg_advisory_xact_lock(${digest.readBigInt64BE(0).toString()}::bigint)`;
  });
}

/** `column = any(ids)` with one parameter, so a long list still fits in one statement. */
function isOneOf(column: AnyPgColumn, ids: string[]): SQL {
  return sql`${column} = any(${sql.param(ids)}::text[])`;
}

/** Runs a locking statement that may not wait; `taskIds` are what the next run should lock first. */
async function orStartOver<T>(query: Promise<T>, taskIds: string[] = []): Promise<T> {
  try {
    return await query;
  } catch (err) {
    if (dbErrorCode(err) === "55P03") throw new StartOver(taskIds);
    throw err;
  }
}

/** Locks the workspace's list of boards itself: new ones, their keys and order, and which is the default. */
export async function lockBoardList(ctx: Ctx): Promise<void> {
  txLocks(ctx, "lockBoardList");
  await lockName(ctx, "board list");
}

export async function lockBoards(ctx: Ctx, ids: string[], lock: BoardLock): Promise<void> {
  await selectBoards(ctx, isOneOf(B.id, ids), lock);
}

async function selectBoards(
  ctx: Ctx,
  where: SQL | undefined,
  lock: BoardLock,
  taskIds: string[] = [],
): Promise<Set<string>> {
  const held = txLocks(ctx, "lockBoards");
  const query = ctx.ws.select({ id: B.id }).from(B).where(where).orderBy(sql`${B.id} collate "C" asc`);
  const boards = held.boards
    ? await orStartOver(query.for(STRENGTH[lock], { noWait: true }), taskIds)
    : await query.for(STRENGTH[lock]);
  if (boards.length) held.boards = true;
  return new Set(boards.map((board) => board.id));
}

/** Locks one live board and returns it as it is now. */
export async function lockBoard(ctx: Ctx, idOrKey: string, lock: BoardLock): Promise<Board> {
  const id = (await resolveBoardId(ctx, idOrKey)) ?? idOrKey;
  await lockBoards(ctx, [id], lock);
  return await requireBoard(ctx, id);
}

export type TaskLockOptions = {
  /** How to lock the boards the tasks are on; `share` unless given. */
  board?: BoardLock;
  /** More boards to lock along with them, such as the one a task moves to. */
  boards?: string[];
};

/** Locks tasks and their boards, and returns the rows as they are now. Unknown ids are left out. */
export async function lockTasks(
  ctx: Ctx,
  ids: string[],
  opts: TaskLockOptions = {},
): Promise<Map<string, TaskRow>> {
  const held = txLocks(ctx, "lockTasks");
  const all = held.tasks ? ids : [...new Set([...ids, ...held.known])];
  const boards = await selectBoards(
    ctx,
    or(
      isOneOf(B.id, opts.boards ?? []),
      sql`${B.id} in (select t.board_id from tasks t where t.workspace_id = ${ctx.workspace.id} and t.id = any(${sql.param(all)}::text[]))`,
    ),
    opts.board ?? "share",
    all,
  );
  const query = ctx.ws.select().from(A).where(isOneOf(A.id, all)).orderBy(sql`${A.id} collate "C" asc`);
  const rows = held.tasks
    ? await orStartOver(query.for("no key update", { noWait: true }), all)
    : await query.for("no key update");
  if (rows.length) held.tasks = true;
  // A task that went to another board while this waited leaves the wrong board locked.
  if (rows.some((row) => !boards.has(row.boardId))) throw new StartOver();
  const wanted = new Set(ids);
  return new Map(rows.filter((row) => wanted.has(row.id)).map((row) => [row.id, row]));
}

/**
 * Locks the tasks `find` names and asks it again until it names no others: some may have joined
 * before the lock was granted. What `find` read last is safe to decide on.
 */
export async function lockFound(
  ctx: Ctx,
  find: () => Promise<string[]>,
  opts: TaskLockOptions = {},
): Promise<Map<string, TaskRow>> {
  const rows = new Map<string, TaskRow>();
  const asked = new Set<string>();
  for (let first = true; ; first = false) {
    const missing = [...new Set(await find())].filter((id) => !asked.has(id));
    if (!first && !missing.length) return rows;
    for (const id of missing) asked.add(id);
    for (const [id, row] of await lockTasks(ctx, missing, opts)) rows.set(id, row);
  }
}

/**
 * Locks tasks this transaction already holds once more, against everything: nobody can put anything
 * below them or point at them any more, which needs no lock on them otherwise. For deleting them for good.
 */
export async function lockForRemoval(ctx: Ctx, ids: string[]): Promise<void> {
  txLocks(ctx, "lockForRemoval");
  const query = ctx.ws.select({ id: A.id }).from(A).where(isOneOf(A.id, ids));
  await orStartOver(query.orderBy(sql`${A.id} collate "C" asc`).for("update", { noWait: true }), ids);
}

function requireLive(row: TaskRow | undefined): TaskRow {
  if (!row || row.deletedAt) throw new ServiceError("not_found", "Task not found");
  return row;
}

/** Locks one live task and returns it as it is now. */
export async function lockTask(
  ctx: Ctx,
  idOrIdentifier: string,
  opts: TaskLockOptions = {},
): Promise<TaskRow> {
  const id = await resolveTaskId(ctx, idOrIdentifier);
  return requireLive((await lockTasks(ctx, [id], opts)).get(id));
}

/** Locks a live task with everything below it, so nothing joins or leaves; the task comes first. */
export async function lockSubtree(
  ctx: Ctx,
  idOrIdentifier: string,
  opts: TaskLockOptions = {},
): Promise<[TaskRow, ...TaskRow[]]> {
  const id = await resolveTaskId(ctx, idOrIdentifier);
  const rows = await lockFound(ctx, async () => [id, ...(await taskDescendantIds(ctx, id))], opts);
  const task = requireLive(rows.get(id));
  return [task, ...[...rows.values()].filter((row) => row.id !== id)];
}

/** Lets one upload at a time decide whether there is room for it. */
export async function lockFileStorage(ctx: Ctx): Promise<void> {
  txLocks(ctx, "lockFileStorage");
  await lockName(ctx, "file storage");
}

/** Makes a second request with the same Idempotency-Key wait for the first one. */
export async function lockIdempotencyKey(ctx: Ctx, scope: string, key: string): Promise<void> {
  txLocks(ctx, "lockIdempotencyKey");
  await lockName(ctx, "idempotency key", scope, key);
}
