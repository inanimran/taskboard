import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { TRASH_TYPES, type TrashType } from "../constants";
import { type Ctx, emitChange, tx } from "../ctx";
import { logActivity } from "./activity";
import { emitDependencyNeighborUpdates, pruneRestoredDependencyCycles } from "./dependencies";
import { purgeIdempotencyKeys } from "./idempotency";
import { closeQuestionsAnsweredBy } from "./questions";
import { nextBoardPosition } from "./shared";

export const isTrashType = (t: string): t is TrashType => (TRASH_TYPES as readonly string[]).includes(t);

export const DEFAULT_TRASH_DAYS = 30;
const DAY_MS = 86_400_000;

export const batchIdOf = (type: TrashType, id: string) => `${type}:${id}`;

type AnyRow = Record<string, unknown> & {
  id: string;
  deletedAt: string | null;
  deletedBy: string | null;
  deleteBatchId: string | null;
};
type TrashRootRow = AnyRow & { deletedAt: string };

function getAny(ctx: Ctx, type: TrashType, id: string): AnyRow | null {
  switch (type) {
    case "board":
      return (
        (ctx.db.select().from(schema.boards).where(eq(schema.boards.id, id)).get() as AnyRow | undefined) ??
        null
      );
    case "stage":
      return (
        (ctx.db.select().from(schema.boardStages).where(eq(schema.boardStages.id, id)).get() as
          | AnyRow
          | undefined) ?? null
      );
    case "task":
      return (
        (ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, id)).get() as AnyRow | undefined) ??
        null
      );
    case "comment":
      return (
        (ctx.db.select().from(schema.taskComments).where(eq(schema.taskComments.id, id)).get() as
          | AnyRow
          | undefined) ?? null
      );
  }
}

function truncate(text: string, max = 80): string {
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function taskLabel(title: unknown): string {
  const text = String(title ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return truncate(text || "Untitled task");
}

function commentLabel(body: unknown): string {
  const text = String(body ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return truncate(text || "Comment");
}

function labelOf(type: TrashType, row: AnyRow): string {
  switch (type) {
    case "board":
    case "stage":
      return String(row.name ?? "");
    case "task":
      return taskLabel(row.title);
    case "comment":
      return commentLabel(row.body);
  }
}

type Mark = { deletedAt: string; deletedBy: string; deleteBatchId: string };

function taskSubtreeLiveIds(ctx: Ctx, rootId: string): string[] {
  return ctx.db
    .all<{ id: string }>(sql`
      with recursive d(id) as (
        select id from tasks where id = ${rootId}
        union
        select t.id from tasks t join d on t.parent_task_id = d.id where t.deleted_at is null
      ) select id from d
    `)
    .map((r) => r.id);
}

function cascadeTasks(ctx: Ctx, ids: string[], mark: Mark): { taskIds: string[]; commentIds: string[] } {
  if (!ids.length) return { taskIds: [], commentIds: [] };
  const taskRows = ctx.db
    .select({ id: schema.tasks.id })
    .from(schema.tasks)
    .where(
      and(
        inArray(schema.tasks.id, ids),
        or(isNull(schema.tasks.deletedAt), eq(schema.tasks.deleteBatchId, mark.deleteBatchId)),
      ),
    )
    .all();
  const taskIds = taskRows.map((r) => r.id);
  if (!taskIds.length) return { taskIds: [], commentIds: [] };
  ctx.db.update(schema.tasks).set(mark).where(inArray(schema.tasks.id, taskIds)).run();
  // Trashing a task clears any missed reminder on it.
  ctx.db
    .update(schema.tasks)
    .set({ reminderSeenAt: sql`coalesce(${schema.tasks.reminderSeenAt}, ${mark.deletedAt})` })
    .where(
      and(
        inArray(schema.tasks.id, taskIds),
        isNotNull(schema.tasks.remindedAt),
        isNull(schema.tasks.reminderSeenAt),
      ),
    )
    .run();
  // Open questions on a trashed task are closed and stay closed after restore.
  ctx.db
    .update(schema.taskComments)
    .set({ answeredAt: mark.deletedAt })
    .where(
      and(
        inArray(schema.taskComments.taskId, taskIds),
        eq(schema.taskComments.needsAnswer, true),
        isNull(schema.taskComments.answeredAt),
        isNull(schema.taskComments.deletedAt),
      ),
    )
    .run();
  const commentRows = ctx.db
    .select({ id: schema.taskComments.id })
    .from(schema.taskComments)
    .where(and(inArray(schema.taskComments.taskId, taskIds), isNull(schema.taskComments.deletedAt)))
    .all();
  const commentIds = commentRows.map((r) => r.id);
  if (commentIds.length) {
    ctx.db.update(schema.taskComments).set(mark).where(inArray(schema.taskComments.id, commentIds)).run();
  }
  return { taskIds, commentIds };
}

/**
 * Moves a record into the trash. Cascades share one batch id (`<type>:<id>`): a board brings its
 * stages, tasks and comments; a task brings its live subtree and their comments. Returns false when
 * the record is gone or already trashed.
 */
export function softDelete(ctx: Ctx, type: TrashType, id: string): boolean {
  return tx(ctx, () => {
    const row = getAny(ctx, type, id);
    if (!row || row.deletedAt) return false;
    const stamp = ctx.now().toISOString();
    const mark: Mark = { deletedAt: stamp, deletedBy: ctx.actor, deleteBatchId: batchIdOf(type, id) };

    if (type === "board") {
      if (row.isDefault) {
        throw new ServiceError(
          "conflict",
          "The default board cannot be deleted. Make another board the default first.",
        );
      }
      ctx.db.update(schema.boards).set(mark).where(eq(schema.boards.id, id)).run();
      emitChange(ctx, { entity: "board", id, boardId: id, action: "deleted" });

      const stageRows = ctx.db
        .select({ id: schema.boardStages.id })
        .from(schema.boardStages)
        .where(and(eq(schema.boardStages.boardId, id), isNull(schema.boardStages.deletedAt)))
        .all();
      const stageIds = stageRows.map((r) => r.id);
      if (stageIds.length) {
        ctx.db.update(schema.boardStages).set(mark).where(inArray(schema.boardStages.id, stageIds)).run();
        for (const stageId of stageIds) {
          emitChange(ctx, { entity: "stage", id: stageId, boardId: id, action: "deleted" });
        }
      }

      const boardTasks = ctx.db
        .select({ id: schema.tasks.id })
        .from(schema.tasks)
        .where(and(eq(schema.tasks.boardId, id), isNull(schema.tasks.deletedAt)))
        .all();
      const { taskIds, commentIds } = cascadeTasks(
        ctx,
        boardTasks.map((r) => r.id),
        mark,
      );
      for (const taskId of taskIds) {
        emitChange(ctx, { entity: "task", id: taskId, boardId: id, action: "deleted" });
      }
      for (const commentId of commentIds) {
        emitChange(ctx, { entity: "comment", id: commentId, boardId: id, action: "deleted" });
      }
      if (taskIds.length) emitDependencyNeighborUpdates(ctx, taskIds);
      return true;
    }

    if (type === "stage") {
      const live =
        ctx.db
          .select({ n: sql<number>`count(*)` })
          .from(schema.boardStages)
          .where(
            and(eq(schema.boardStages.boardId, row.boardId as string), isNull(schema.boardStages.deletedAt)),
          )
          .get()?.n ?? 0;
      if (live <= 1) {
        throw new ServiceError("conflict", "A board needs at least one stage. Add another stage first.");
      }
      ctx.db.update(schema.boardStages).set(mark).where(eq(schema.boardStages.id, id)).run();
      emitChange(ctx, {
        entity: "stage",
        id,
        boardId: row.boardId as string,
        action: "deleted",
      });
      return true;
    }

    if (type === "task") {
      const subtree = taskSubtreeLiveIds(ctx, id);
      const { taskIds, commentIds } = cascadeTasks(ctx, subtree, mark);
      for (const taskId of taskIds) {
        emitChange(ctx, { entity: "task", id: taskId, boardId: row.boardId as string, action: "deleted" });
      }
      for (const commentId of commentIds) {
        emitChange(ctx, {
          entity: "comment",
          id: commentId,
          boardId: row.boardId as string,
          action: "deleted",
        });
      }
      if (taskIds.length) emitDependencyNeighborUpdates(ctx, taskIds);
      return true;
    }

    // comment
    ctx.db
      .update(schema.taskComments)
      .set({ ...mark, answeredAt: stamp })
      .where(eq(schema.taskComments.id, id))
      .run();
    const task = ctx.db
      .select({ boardId: schema.tasks.boardId })
      .from(schema.tasks)
      .where(eq(schema.tasks.id, row.taskId as string))
      .get();
    emitChange(ctx, { entity: "comment", id, boardId: task?.boardId ?? null, action: "deleted" });
    return true;
  });
}

function parseBatchId(batchId: string): { type: TrashType; id: string } {
  const i = batchId.indexOf(":");
  const type = batchId.slice(0, i);
  const id = batchId.slice(i + 1);
  if (i < 1 || !isTrashType(type) || !id) throw new ServiceError("not_found", "trash entry not found");
  return { type, id };
}

type MemberRows = { board: AnyRow[]; stage: AnyRow[]; task: AnyRow[]; comment: AnyRow[] };

function batchMembers(ctx: Ctx, batchId: string): MemberRows {
  const rows = (table: "boards" | "stages" | "tasks" | "comments"): AnyRow[] => {
    switch (table) {
      case "boards":
        return ctx.db
          .select()
          .from(schema.boards)
          .where(and(eq(schema.boards.deleteBatchId, batchId), isNotNull(schema.boards.deletedAt)))
          .all() as unknown as AnyRow[];
      case "stages":
        return ctx.db
          .select()
          .from(schema.boardStages)
          .where(and(eq(schema.boardStages.deleteBatchId, batchId), isNotNull(schema.boardStages.deletedAt)))
          .all() as unknown as AnyRow[];
      case "tasks":
        return ctx.db
          .select()
          .from(schema.tasks)
          .where(and(eq(schema.tasks.deleteBatchId, batchId), isNotNull(schema.tasks.deletedAt)))
          .all() as unknown as AnyRow[];
      case "comments":
        return ctx.db
          .select()
          .from(schema.taskComments)
          .where(
            and(eq(schema.taskComments.deleteBatchId, batchId), isNotNull(schema.taskComments.deletedAt)),
          )
          .all() as unknown as AnyRow[];
    }
  };
  return {
    board: rows("boards"),
    stage: rows("stages"),
    task: rows("tasks"),
    comment: rows("comments"),
  };
}

/** Refuses restoring an older recurring occurrence while a newer open occurrence is still live. */
function refuseSupersededOccurrence(ctx: Ctx, batchId: string): void {
  const clash = ctx.db.get<{ title: string | null }>(sql`
    with recursive chain(tid, id, depth) as (
      select t.id, src.next_task_id, 1
      from tasks t
      join task_activity a on a.task_id = t.id and a.action = 'task.spawned'
      join tasks src on src.id = json_extract(a.details, '$.from')
      where t.delete_batch_id = ${batchId} and t.deleted_at is not null and t.status = 'open'
        and src.next_task_id is not null and src.next_task_id <> t.id
      union
      select c.tid, n.next_task_id, c.depth + 1
      from tasks n join chain c on n.id = c.id
      where n.next_task_id is not null and c.depth < 1000
    )
    select t.title as title
    from chain c
    join tasks live on live.id = c.id
    join tasks t on t.id = c.tid
    where live.deleted_at is null and live.status = 'open'
    limit 1
  `);
  if (!clash) return;
  const title = clash.title?.trim() || "Untitled task";
  throw new ServiceError(
    "conflict",
    `restore: "${title}" is an older occurrence of a recurring task, and a newer occurrence is already open. Complete or trash the newer one first.`,
  );
}

function assertParentLive(ctx: Ctx, parentType: TrashType, parentId: string, batchId: string): void {
  const parent = getAny(ctx, parentType, parentId);
  if (parent?.deletedAt && parent.deleteBatchId !== batchId) {
    throw new ServiceError("conflict", `restore the ${parentType} first: it is in the trash`);
  }
}

function restoreTaskStages(ctx: Ctx, tasks: AnyRow[]): void {
  const nowIso = ctx.now().toISOString();
  for (const task of tasks) {
    if (task.parentTaskId) continue;
    const stageId = task.stageId as string | null;
    const stage = stageId
      ? ctx.db
          .select({ id: schema.boardStages.id })
          .from(schema.boardStages)
          .where(and(eq(schema.boardStages.id, stageId), isNull(schema.boardStages.deletedAt)))
          .get()
      : undefined;
    if (stage) continue;
    const first = ctx.db
      .select({ id: schema.boardStages.id })
      .from(schema.boardStages)
      .where(
        and(eq(schema.boardStages.boardId, task.boardId as string), isNull(schema.boardStages.deletedAt)),
      )
      .orderBy(asc(schema.boardStages.position), asc(schema.boardStages.createdAt))
      .get();
    if (!first || first.id === stageId) continue;
    ctx.db
      .update(schema.tasks)
      .set({ stageId: first.id, updatedAt: nowIso })
      .where(eq(schema.tasks.id, task.id))
      .run();
    emitChange(ctx, {
      entity: "task",
      id: task.id,
      boardId: task.boardId as string,
      action: "updated",
    });
  }
}

export type RestoreResult = { restored: Record<string, number> };

/**
 * Brings back a whole trash batch (the root and everything deleted with it). A standalone child
 * refuses while its parent is still in the trash, and an expired batch cannot be restored.
 */
export function restoreBatch(
  ctx: Ctx,
  batchId: string,
  opts: { olderThanDays?: number } = {},
): RestoreResult {
  const root = parseBatchId(batchId);
  return tx(ctx, () => {
    const members = batchMembers(ctx, batchId);
    const total = members.board.length + members.stage.length + members.task.length + members.comment.length;
    const rootRow = getAny(ctx, root.type, root.id);
    if (!total || !rootRow?.deletedAt || rootRow.deleteBatchId !== batchId) {
      if (root.type === "task" && rootRow?.deletedAt && rootRow.deleteBatchId !== batchId) {
        const ownerBatch = rootRow.deleteBatchId;
        let owner = typeof rootRow.parentTaskId === "string" ? rootRow.parentTaskId : null;
        if (ownerBatch) {
          const parsedOwner = parseBatchId(ownerBatch);
          if (parsedOwner.type === "task") owner = parsedOwner.id;
        }
        const ownerRow = owner ? getAny(ctx, "task", owner) : null;
        if (ownerRow) {
          const board = ctx.db
            .select({ key: schema.boards.key })
            .from(schema.boards)
            .where(eq(schema.boards.id, ownerRow.boardId as string))
            .get();
          const identifier = `${board?.key ?? "TSK"}-${String(ownerRow.number)}`;
          throw new ServiceError(
            "invalid",
            `This task was trashed with ${identifier}; restore ${identifier} instead`,
          );
        }
      }
      throw new ServiceError("not_found", "trash entry not found");
    }
    const days = opts.olderThanDays ?? DEFAULT_TRASH_DAYS;
    const cutoff = new Date(ctx.now().getTime() - days * DAY_MS).toISOString();
    if (rootRow.deletedAt < cutoff) {
      throw new ServiceError("conflict", "this entry is past the trash retention period and is being purged");
    }
    refuseSupersededOccurrence(ctx, batchId);

    if (root.type === "stage") assertParentLive(ctx, "board", rootRow.boardId as string, batchId);
    if (root.type === "task") {
      if (rootRow.parentTaskId) assertParentLive(ctx, "task", rootRow.parentTaskId as string, batchId);
      assertParentLive(ctx, "board", rootRow.boardId as string, batchId);
    }
    if (root.type === "comment") {
      assertParentLive(ctx, "task", rootRow.taskId as string, batchId);
    }

    const restored: Record<string, number> = {};
    if (members.comment.length) {
      const ids = members.comment.map((r) => r.id);
      ctx.db
        .update(schema.taskComments)
        .set({ deletedAt: null, deletedBy: null, deleteBatchId: null })
        .where(inArray(schema.taskComments.id, ids))
        .run();
      const targets = ctx.db
        .select({ id: schema.tasks.id, boardId: schema.tasks.boardId })
        .from(schema.taskMentions)
        .innerJoin(schema.tasks, eq(schema.tasks.id, schema.taskMentions.targetTaskId))
        .where(inArray(schema.taskMentions.sourceCommentId, ids))
        .all();
      const seen = new Set<string>();
      for (const target of targets) {
        if (seen.has(target.id)) continue;
        seen.add(target.id);
        emitChange(ctx, { entity: "task", id: target.id, boardId: target.boardId, action: "updated" });
      }
      restored.comment = ids.length;
    }
    if (members.task.length) {
      const ids = members.task.map((r) => r.id);
      ctx.db
        .update(schema.tasks)
        .set({ deletedAt: null, deletedBy: null, deleteBatchId: null })
        .where(inArray(schema.tasks.id, ids))
        .run();
      restored.task = ids.length;
    }
    if (members.stage.length) {
      const ids = members.stage.map((r) => r.id);
      ctx.db
        .update(schema.boardStages)
        .set({ deletedAt: null, deletedBy: null, deleteBatchId: null })
        .where(inArray(schema.boardStages.id, ids))
        .run();
      restored.stage = ids.length;
    }
    if (members.board.length) {
      const ids = members.board.map((r) => r.id);
      ctx.db
        .update(schema.boards)
        .set({ deletedAt: null, deletedBy: null, deleteBatchId: null })
        .where(inArray(schema.boards.id, ids))
        .run();
      ctx.db
        .update(schema.boards)
        .set({ position: nextBoardPosition(ctx) })
        .where(inArray(schema.boards.id, ids))
        .run();
      restored.board = ids.length;
    }

    restoreTaskStages(ctx, members.task);
    if (members.task.length) {
      const restoredTaskIds = members.task.map((r) => r.id);
      pruneRestoredDependencyCycles(ctx, restoredTaskIds);
      emitDependencyNeighborUpdates(ctx, restoredTaskIds);
    }
    for (const row of members.comment) {
      closeQuestionsAnsweredBy(ctx, {
        id: row.id,
        taskId: row.taskId as string,
        createdAt: row.createdAt as string,
        authorLabel: row.authorLabel as string | null,
        needsAnswer: Boolean(row.needsAnswer),
      });
    }

    for (const row of members.board) {
      emitChange(ctx, { entity: "board", id: row.id, boardId: row.id, action: "restored" });
      logActivity(ctx, { boardId: row.id, action: "board.restored" });
    }
    for (const row of members.stage) {
      emitChange(ctx, { entity: "stage", id: row.id, boardId: row.boardId as string, action: "restored" });
      logActivity(ctx, {
        boardId: row.boardId as string,
        action: "board_stage.restored",
        details: { name: row.name },
      });
    }
    for (const row of members.task) {
      emitChange(ctx, { entity: "task", id: row.id, boardId: row.boardId as string, action: "restored" });
      logActivity(ctx, { taskId: row.id, boardId: row.boardId as string, action: "task.restored" });
    }
    for (const row of members.comment) {
      const task = ctx.db
        .select({ boardId: schema.tasks.boardId })
        .from(schema.tasks)
        .where(eq(schema.tasks.id, row.taskId as string))
        .get();
      const boardId = task?.boardId ?? null;
      emitChange(ctx, { entity: "comment", id: row.id, boardId, action: "restored" });
      logActivity(ctx, {
        taskId: row.taskId as string,
        boardId,
        action: "task_comment.restored",
        details: { commentId: row.id, body: row.body },
      });
    }
    return { restored };
  });
}

export type TrashItem = {
  type: TrashType;
  id: string;
  label: string;
  deletedAt: string;
  batchId: string;
};

export function listTrash(
  ctx: Ctx,
  opts: { limit?: number; offset?: number; type?: TrashType } = {},
): { items: TrashItem[]; total: number } {
  const types = opts.type ? [opts.type] : [...TRASH_TYPES];
  const items: TrashItem[] = [];

  const boardsRows = types.includes("board")
    ? (ctx.db
        .select()
        .from(schema.boards)
        .where(
          and(
            isNotNull(schema.boards.deletedAt),
            sql`${schema.boards.deleteBatchId} = 'board:' || ${schema.boards.id}`,
          ),
        )
        .all() as unknown as TrashRootRow[])
    : [];
  for (const row of boardsRows) {
    items.push({
      type: "board",
      id: row.id,
      label: labelOf("board", row),
      deletedAt: row.deletedAt,
      batchId: batchIdOf("board", row.id),
    });
  }

  const stageRows = types.includes("stage")
    ? (ctx.db
        .select()
        .from(schema.boardStages)
        .where(
          and(
            isNotNull(schema.boardStages.deletedAt),
            sql`${schema.boardStages.deleteBatchId} = 'stage:' || ${schema.boardStages.id}`,
          ),
        )
        .all() as unknown as TrashRootRow[])
    : [];
  for (const row of stageRows) {
    items.push({
      type: "stage",
      id: row.id,
      label: labelOf("stage", row),
      deletedAt: row.deletedAt,
      batchId: batchIdOf("stage", row.id),
    });
  }

  const taskRows = types.includes("task")
    ? (ctx.db
        .select()
        .from(schema.tasks)
        .where(
          and(
            isNotNull(schema.tasks.deletedAt),
            sql`${schema.tasks.deleteBatchId} = 'task:' || ${schema.tasks.id}`,
          ),
        )
        .all() as unknown as TrashRootRow[])
    : [];
  for (const row of taskRows) {
    items.push({
      type: "task",
      id: row.id,
      label: labelOf("task", row),
      deletedAt: row.deletedAt,
      batchId: batchIdOf("task", row.id),
    });
  }

  const commentRows = types.includes("comment")
    ? (ctx.db
        .select()
        .from(schema.taskComments)
        .where(
          and(
            isNotNull(schema.taskComments.deletedAt),
            sql`${schema.taskComments.deleteBatchId} = 'comment:' || ${schema.taskComments.id}`,
          ),
        )
        .all() as unknown as TrashRootRow[])
    : [];
  for (const row of commentRows) {
    items.push({
      type: "comment",
      id: row.id,
      label: labelOf("comment", row),
      deletedAt: row.deletedAt,
      batchId: batchIdOf("comment", row.id),
    });
  }

  items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt) || a.id.localeCompare(b.id));
  const total = items.length;
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const limit = Math.max(1, Math.floor(opts.limit ?? 50));
  return { items: items.slice(offset, offset + limit), total };
}

/** Hard-deletes every trash batch whose rows were deleted more than `olderThanDays` ago. */
export function purgeTrash(ctx: Ctx, olderThanDays = DEFAULT_TRASH_DAYS): number {
  return tx(ctx, () => {
    purgeIdempotencyKeys(ctx);
    const cutoff = new Date(ctx.now().getTime() - olderThanDays * DAY_MS).toISOString();
    const expired = new Set<string>();
    const collect = (rows: { deleteBatchId: string | null }[]) => {
      for (const row of rows) if (row.deleteBatchId) expired.add(row.deleteBatchId);
    };
    collect(
      ctx.db
        .select({ deleteBatchId: schema.boards.deleteBatchId })
        .from(schema.boards)
        .where(and(isNotNull(schema.boards.deletedAt), sql`${schema.boards.deletedAt} < ${cutoff}`))
        .all(),
    );
    collect(
      ctx.db
        .select({ deleteBatchId: schema.boardStages.deleteBatchId })
        .from(schema.boardStages)
        .where(and(isNotNull(schema.boardStages.deletedAt), sql`${schema.boardStages.deletedAt} < ${cutoff}`))
        .all(),
    );
    collect(
      ctx.db
        .select({ deleteBatchId: schema.tasks.deleteBatchId })
        .from(schema.tasks)
        .where(and(isNotNull(schema.tasks.deletedAt), sql`${schema.tasks.deletedAt} < ${cutoff}`))
        .all(),
    );
    collect(
      ctx.db
        .select({ deleteBatchId: schema.taskComments.deleteBatchId })
        .from(schema.taskComments)
        .where(
          and(isNotNull(schema.taskComments.deletedAt), sql`${schema.taskComments.deletedAt} < ${cutoff}`),
        )
        .all(),
    );
    if (!expired.size) return 0;
    const batchIds = [...expired];

    const boardsRows = ctx.db
      .select()
      .from(schema.boards)
      .where(inArray(schema.boards.deleteBatchId, batchIds))
      .all() as unknown as AnyRow[];
    const stageRows = ctx.db
      .select()
      .from(schema.boardStages)
      .where(inArray(schema.boardStages.deleteBatchId, batchIds))
      .all() as unknown as AnyRow[];
    const taskRows = ctx.db
      .select()
      .from(schema.tasks)
      .where(inArray(schema.tasks.deleteBatchId, batchIds))
      .all() as unknown as AnyRow[];
    const commentRows = ctx.db
      .select()
      .from(schema.taskComments)
      .where(inArray(schema.taskComments.deleteBatchId, batchIds))
      .all() as unknown as AnyRow[];

    const commentTaskIds = [...new Set(commentRows.map((r) => r.taskId as string))];
    const taskBoard = new Map<string, string>();
    if (commentTaskIds.length) {
      for (const task of ctx.db
        .select({ id: schema.tasks.id, boardId: schema.tasks.boardId })
        .from(schema.tasks)
        .where(inArray(schema.tasks.id, commentTaskIds))
        .all()) {
        taskBoard.set(task.id, task.boardId);
      }
    }

    for (const board of boardsRows) {
      ctx.db
        .insert(schema.retiredBoardKeys)
        .values({
          key: String(board.key).toUpperCase(),
          boardId: board.id,
          retiredAt: ctx.now().toISOString(),
        })
        .onConflictDoNothing()
        .run();
    }

    if (commentRows.length) {
      ctx.db.delete(schema.taskComments).where(inArray(schema.taskComments.deleteBatchId, batchIds)).run();
    }
    if (taskRows.length) {
      ctx.db.delete(schema.tasks).where(inArray(schema.tasks.deleteBatchId, batchIds)).run();
    }
    if (stageRows.length) {
      ctx.db.delete(schema.boardStages).where(inArray(schema.boardStages.deleteBatchId, batchIds)).run();
    }
    if (boardsRows.length) {
      ctx.db.delete(schema.boards).where(inArray(schema.boards.deleteBatchId, batchIds)).run();
    }
    if (taskRows.length) {
      ctx.db
        .delete(schema.taskActivity)
        .where(
          inArray(
            schema.taskActivity.taskId,
            taskRows.map((row) => row.id),
          ),
        )
        .run();
    }
    if (boardsRows.length) {
      ctx.db
        .delete(schema.taskActivity)
        .where(
          inArray(
            schema.taskActivity.boardId,
            boardsRows.map((row) => row.id),
          ),
        )
        .run();
    }

    for (const row of boardsRows) {
      emitChange(ctx, { entity: "board", id: row.id, boardId: row.id, action: "purged" });
    }
    for (const row of stageRows) {
      emitChange(ctx, { entity: "stage", id: row.id, boardId: row.boardId as string, action: "purged" });
    }
    for (const row of taskRows) {
      emitChange(ctx, { entity: "task", id: row.id, boardId: row.boardId as string, action: "purged" });
    }
    for (const row of commentRows) {
      emitChange(ctx, {
        entity: "comment",
        id: row.id,
        boardId: taskBoard.get(row.taskId as string) ?? null,
        action: "purged",
      });
    }
    return boardsRows.length + stageRows.length + taskRows.length + commentRows.length;
  });
}
