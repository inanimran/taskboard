import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, getTableColumns, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { TRASH_TYPES, type TrashType } from "../constants";
import { type Ctx, emitChange, StartOver, snapshot, tx } from "../ctx";
import { taskIdentifierOf } from "../identifiers";
import type { NewRow } from "../workspaceDb";
import { restorableComments } from "./commentAccess";
import { emitDependencyNeighborUpdates, pruneRestoredDependencyCycles } from "./dependencies";
import { purgeIdempotencyKeys } from "./idempotency";
import { lockBoardList, lockBoards, lockFound, lockTasks } from "./locks";
import { closeQuestionsAnsweredBy } from "./questions";
import { nextBoardPosition } from "./shared";
import { chunks, insertMany } from "./util";

export const isTrashType = (t: string): t is TrashType => (TRASH_TYPES as readonly string[]).includes(t);

export const DEFAULT_TRASH_DAYS = 30;
const DAY_MS = 86_400_000;

export const batchIdOf = (type: TrashType, id: string) => `${type}:${id}`;

type AnyRow = Record<string, unknown> & {
  id: string;
  deletedAt: string | null;
  deletedBy: string | null;
  deletedByUserId: string | null;
  deleteBatchId: string | null;
};
type TrashRootRow = AnyRow & { deletedAt: string };

async function getAny(ctx: Ctx, type: TrashType, id: string): Promise<AnyRow | null> {
  switch (type) {
    case "board": {
      const [row] = await ctx.ws.select().from(schema.boards).where(eq(schema.boards.id, id)).limit(1);
      return (row as AnyRow | undefined) ?? null;
    }
    case "stage": {
      const [row] = await ctx.ws
        .select()
        .from(schema.boardStages)
        .where(eq(schema.boardStages.id, id))
        .limit(1);
      return (row as AnyRow | undefined) ?? null;
    }
    case "task": {
      const [row] = await ctx.ws.select().from(schema.tasks).where(eq(schema.tasks.id, id)).limit(1);
      return (row as AnyRow | undefined) ?? null;
    }
    case "comment": {
      const [row] = await ctx.ws
        .select()
        .from(schema.taskComments)
        .where(eq(schema.taskComments.id, id))
        .limit(1);
      return (row as AnyRow | undefined) ?? null;
    }
    case "attachment": {
      const R = schema.fileRefs;
      const [row] = await ctx.ws
        .select()
        .from(R)
        .where(and(eq(R.id, id), eq(R.place, "task")))
        .limit(1);
      return (row as AnyRow | undefined) ?? null;
    }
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
    case "attachment":
      return String(row.name ?? "");
    case "task":
      return taskLabel(row.title);
    case "comment":
      return commentLabel(row.body);
  }
}

type Mark = {
  deletedAt: string;
  deletedBy: string;
  deletedByUserId: string | null;
  deleteBatchId: string;
};

async function taskSubtreeLiveIds(ctx: Ctx, rootId: string): Promise<string[]> {
  const result = await ctx.ws.execute<{ id: string }>(
    (workspaceId) => sql`
    with recursive d(id) as (
      select id from tasks where workspace_id = ${workspaceId} and id = ${rootId}
      union
      select t.id from tasks t join d on t.parent_task_id = d.id
      where t.workspace_id = ${workspaceId} and t.deleted_at is null
    ) select id from d
  `,
  );
  return result.rows.map((r) => r.id);
}

async function cascadeTasks(
  ctx: Ctx,
  ids: string[],
  mark: Mark,
): Promise<{ taskIds: string[]; commentIds: string[] }> {
  if (!ids.length) return { taskIds: [], commentIds: [] };
  const taskRows = await ctx.ws
    .select({ id: schema.tasks.id })
    .from(schema.tasks)
    .where(
      and(
        inArray(schema.tasks.id, ids),
        or(isNull(schema.tasks.deletedAt), eq(schema.tasks.deleteBatchId, mark.deleteBatchId)),
      ),
    )
    .orderBy(sql`${schema.tasks.id} collate "C" asc`);
  const taskIds = taskRows.map((r) => r.id);
  if (!taskIds.length) return { taskIds: [], commentIds: [] };
  await ctx.ws.update(schema.tasks).set(mark).where(inArray(schema.tasks.id, taskIds));
  // Trashing a task clears any missed reminder on it.
  await ctx.ws
    .update(schema.tasks)
    .set({ reminderSeenAt: sql`coalesce(${schema.tasks.reminderSeenAt}, ${mark.deletedAt})` })
    .where(
      and(
        inArray(schema.tasks.id, taskIds),
        isNotNull(schema.tasks.remindedAt),
        isNull(schema.tasks.reminderSeenAt),
      ),
    );
  // Trashing also clears any unseen assignment notice, without resurrecting it on restore.
  await ctx.ws
    .update(schema.tasks)
    .set({ assignmentSeenAt: sql`coalesce(${schema.tasks.assignmentSeenAt}, ${mark.deletedAt})` })
    .where(
      and(
        inArray(schema.tasks.id, taskIds),
        isNotNull(schema.tasks.assigneeId),
        isNull(schema.tasks.assignmentSeenAt),
      ),
    );
  // Open questions on a trashed task are closed and stay closed after restore.
  await ctx.ws
    .update(schema.taskComments)
    .set({ answeredAt: mark.deletedAt })
    .where(
      and(
        inArray(schema.taskComments.taskId, taskIds),
        eq(schema.taskComments.needsAnswer, true),
        isNull(schema.taskComments.answeredAt),
        isNull(schema.taskComments.deletedAt),
      ),
    );
  const commentRows = await ctx.ws
    .select({ id: schema.taskComments.id })
    .from(schema.taskComments)
    .where(and(inArray(schema.taskComments.taskId, taskIds), isNull(schema.taskComments.deletedAt)))
    .orderBy(asc(schema.taskComments.seq));
  const commentIds = commentRows.map((r) => r.id);
  if (commentIds.length) {
    await ctx.ws.update(schema.taskComments).set(mark).where(inArray(schema.taskComments.id, commentIds));
  }
  return { taskIds, commentIds };
}

/**
 * Moves a record into the trash. Cascades share one batch id (`<type>:<id>`): a board brings its
 * stages, tasks and comments; a task brings its live subtree and their comments. Returns false when
 * the record is gone or already trashed. The caller has locked it: a task with its subtree, a comment
 * or an attachment with its task, a board or a stage's board as `exclusive`.
 */
export async function softDelete(ctx: Ctx, type: TrashType, id: string): Promise<boolean> {
  return await tx(ctx, async (ctx) => {
    const row = await getAny(ctx, type, id);
    if (!row || row.deletedAt) return false;
    const stamp = ctx.now().toISOString();
    const mark: Mark = {
      deletedAt: stamp,
      deletedBy: ctx.actor,
      deletedByUserId: ctx.userId,
      deleteBatchId: batchIdOf(type, id),
    };

    if (type === "board") {
      await ctx.ws.update(schema.boards).set(mark).where(eq(schema.boards.id, id));
      emitChange(ctx, { entity: "board", id, boardId: id, action: "deleted" });

      const stageRows = await ctx.ws
        .select({ id: schema.boardStages.id })
        .from(schema.boardStages)
        .where(and(eq(schema.boardStages.boardId, id), isNull(schema.boardStages.deletedAt)));
      const stageIds = stageRows.map((r) => r.id);
      if (stageIds.length) {
        await ctx.ws.update(schema.boardStages).set(mark).where(inArray(schema.boardStages.id, stageIds));
        for (const stageId of stageIds) {
          emitChange(ctx, { entity: "stage", id: stageId, boardId: id, action: "deleted" });
        }
      }

      const boardTasks = await ctx.ws
        .select({ id: schema.tasks.id })
        .from(schema.tasks)
        .where(and(eq(schema.tasks.boardId, id), isNull(schema.tasks.deletedAt)));
      const { taskIds, commentIds } = await cascadeTasks(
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
      if (taskIds.length) await emitDependencyNeighborUpdates(ctx, taskIds);
      return true;
    }

    if (type === "stage") {
      const [liveRow] = await ctx.ws
        .select({ n: sql<number>`count(*)` })
        .from(schema.boardStages)
        .where(
          and(eq(schema.boardStages.boardId, row.boardId as string), isNull(schema.boardStages.deletedAt)),
        )
        .limit(1);
      const live = Number(liveRow?.n ?? 0);
      if (live <= 1) {
        throw new ServiceError("conflict", "A board needs at least one stage. Add another stage first.");
      }
      await ctx.ws.update(schema.boardStages).set(mark).where(eq(schema.boardStages.id, id));
      emitChange(ctx, {
        entity: "stage",
        id,
        boardId: row.boardId as string,
        action: "deleted",
      });
      return true;
    }

    if (type === "task") {
      const subtree = await taskSubtreeLiveIds(ctx, id);
      const { taskIds, commentIds } = await cascadeTasks(ctx, subtree, mark);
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
      if (taskIds.length) await emitDependencyNeighborUpdates(ctx, taskIds);
      return true;
    }

    const [task] = await ctx.ws
      .select({ boardId: schema.tasks.boardId })
      .from(schema.tasks)
      .where(eq(schema.tasks.id, row.taskId as string))
      .limit(1);
    const boardId = task?.boardId ?? null;
    if (type === "attachment") {
      await ctx.ws.update(schema.fileRefs).set(mark).where(eq(schema.fileRefs.id, id));
      emitChange(ctx, { entity: "task", id: row.taskId as string, boardId, action: "updated" });
      return true;
    }

    // comment
    await ctx.ws
      .update(schema.taskComments)
      .set({ ...mark, answeredAt: stamp })
      .where(eq(schema.taskComments.id, id));
    emitChange(ctx, { entity: "comment", id, boardId, action: "deleted" });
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

type MemberRows = Record<TrashType, AnyRow[]>;

async function batchMembers(ctx: Ctx, batchId: string): Promise<MemberRows> {
  const rows = async (
    table: "boards" | "stages" | "tasks" | "comments" | "attachments",
  ): Promise<AnyRow[]> => {
    switch (table) {
      case "boards":
        return (await ctx.ws
          .select()
          .from(schema.boards)
          .where(and(eq(schema.boards.deleteBatchId, batchId), isNotNull(schema.boards.deletedAt)))
          .orderBy(sql`${schema.boards.id} collate "C" asc`)) as unknown as AnyRow[];
      case "stages":
        return (await ctx.ws
          .select()
          .from(schema.boardStages)
          .where(and(eq(schema.boardStages.deleteBatchId, batchId), isNotNull(schema.boardStages.deletedAt)))
          .orderBy(sql`${schema.boardStages.id} collate "C" asc`)) as unknown as AnyRow[];
      case "tasks":
        return (await ctx.ws
          .select()
          .from(schema.tasks)
          .where(and(eq(schema.tasks.deleteBatchId, batchId), isNotNull(schema.tasks.deletedAt)))
          .orderBy(sql`${schema.tasks.id} collate "C" asc`)) as unknown as AnyRow[];
      case "comments":
        return (await ctx.ws
          .select()
          .from(schema.taskComments)
          .where(
            and(eq(schema.taskComments.deleteBatchId, batchId), isNotNull(schema.taskComments.deletedAt)),
          )
          .orderBy(asc(schema.taskComments.seq))) as unknown as AnyRow[];
      case "attachments":
        return (await ctx.ws
          .select({ ...getTableColumns(schema.fileRefs), name: schema.files.name, size: schema.files.size })
          .from(schema.fileRefs)
          .innerJoin(schema.files, eq(schema.files.id, schema.fileRefs.fileId))
          .where(
            and(eq(schema.fileRefs.deleteBatchId, batchId), isNotNull(schema.fileRefs.deletedAt)),
          )) as unknown as AnyRow[];
    }
  };
  return {
    board: await rows("boards"),
    stage: await rows("stages"),
    task: await rows("tasks"),
    comment: await rows("comments"),
    attachment: await rows("attachments"),
  };
}

/** Refuses restoring an older recurring occurrence while a newer open occurrence is still live. */
async function refuseSupersededOccurrence(ctx: Ctx, batchId: string): Promise<void> {
  const result = await ctx.ws.execute<{ title: string | null }>(
    (workspaceId) => sql`
    with recursive chain(tid, id, depth) as (
      select t.id, src.next_task_id, 1
      from tasks t
      join task_activity a on a.workspace_id = t.workspace_id and a.task_id = t.id and a.action = 'task.spawned'
      join tasks src on src.workspace_id = t.workspace_id and src.id = a.details->>'from'
      where t.workspace_id = ${workspaceId} and t.delete_batch_id = ${batchId} and t.deleted_at is not null and t.status = 'open'
        and src.next_task_id is not null and src.next_task_id <> t.id
      union
      select c.tid, n.next_task_id, c.depth + 1
      from tasks n join chain c on n.id = c.id
      where n.workspace_id = ${workspaceId} and n.next_task_id is not null and c.depth < 1000
    )
    select t.title as title
    from chain c
    join tasks live on live.workspace_id = ${workspaceId} and live.id = c.id
    join tasks t on t.workspace_id = ${workspaceId} and t.id = c.tid
    where live.deleted_at is null and live.status = 'open'
    limit 1
  `,
  );
  const clash = result.rows[0];
  if (!clash) return;
  const title = clash.title?.trim() || "Untitled task";
  throw new ServiceError(
    "conflict",
    `restore: "${title}" is an older occurrence of a recurring task, and a newer occurrence is already open. Complete or trash the newer one first.`,
  );
}

async function assertParentLive(
  ctx: Ctx,
  parentType: TrashType,
  parentId: string,
  batchId: string,
): Promise<void> {
  const parent = await getAny(ctx, parentType, parentId);
  if (parent?.deletedAt && parent.deleteBatchId !== batchId) {
    throw new ServiceError("conflict", `restore the ${parentType} first: it is in the trash`);
  }
}

/** The tasks in these trash batches. */
export async function trashedTaskIds(ctx: Ctx, batchIds: string[]): Promise<string[]> {
  if (!batchIds.length) return [];
  const members = await ctx.ws
    .select({ id: schema.tasks.id })
    .from(schema.tasks)
    .where(inArray(schema.tasks.deleteBatchId, batchIds));
  return members.map((task) => task.id);
}

/**
 * Locks what a restore brings back. The parent of a restored task stays as it is without a lock of
 * its own: whoever deletes or moves a parent locks everything below it, trashed or not.
 */
async function lockTrashBatch(ctx: Ctx, batchId: string, root: { type: TrashType; id: string }) {
  if (root.type === "board") {
    await lockBoardList(ctx);
    await lockBoards(ctx, [root.id], "exclusive");
    return;
  }
  const row = await getAny(ctx, root.type, root.id);
  if (!row) return;
  if (root.type === "stage") await lockBoards(ctx, [row.boardId as string], "change");
  if (root.type === "comment" || root.type === "attachment") await lockTasks(ctx, [row.taskId as string]);
  if (root.type === "task") {
    await lockFound(ctx, async () => [root.id, ...(await trashedTaskIds(ctx, [batchId]))], {
      board: "change",
    });
  }
}

async function restoreTaskStages(ctx: Ctx, tasks: AnyRow[]): Promise<void> {
  const top = tasks.filter((task) => !task.parentTaskId);
  if (!top.length) return;
  const nowIso = ctx.now().toISOString();
  const boards = [...new Set(top.map((task) => task.boardId as string))];
  const stageIds = [
    ...new Set(top.map((task) => task.stageId).filter((id): id is string => typeof id === "string")),
  ];
  const stageWhere = [isNull(schema.boardStages.deletedAt)];
  const scope = stageIds.length
    ? or(inArray(schema.boardStages.boardId, boards), inArray(schema.boardStages.id, stageIds))
    : inArray(schema.boardStages.boardId, boards);
  if (scope) stageWhere.push(scope);
  const stages = await ctx.ws
    .select({
      id: schema.boardStages.id,
      boardId: schema.boardStages.boardId,
      position: schema.boardStages.position,
      createdAt: schema.boardStages.createdAt,
    })
    .from(schema.boardStages)
    .where(and(...stageWhere))
    .orderBy(
      sql`${schema.boardStages.boardId} collate "C" asc`,
      asc(schema.boardStages.position),
      asc(schema.boardStages.createdAt),
      sql`${schema.boardStages.id} collate "C" asc`,
    );
  const liveStageIds = new Set(stages.map((stage) => stage.id));
  const firstByBoard = new Map<string, string>();
  for (const stage of stages) {
    if (!firstByBoard.has(stage.boardId)) firstByBoard.set(stage.boardId, stage.id);
  }
  const updates: Array<{ id: string; stageId: string; boardId: string }> = [];
  for (const task of top) {
    const stageId = task.stageId as string | null;
    if (stageId && liveStageIds.has(stageId)) continue;
    const first = firstByBoard.get(task.boardId as string);
    if (!first || first === stageId) continue;
    updates.push({ id: task.id, stageId: first, boardId: task.boardId as string });
  }
  for (const chunk of chunks(updates)) {
    if (!chunk.length) continue;
    const values = sql.join(
      chunk.map((item) => sql`(${item.id}::text, ${item.stageId}::text)`),
      sql`, `,
    );
    await ctx.ws.execute(
      (workspaceId) => sql`
      update tasks as t
      set stage_id = v.stage_id, updated_at = ${nowIso}::timestamptz
      from (values ${values}) as v(id, stage_id)
      where t.workspace_id = ${workspaceId} and t.id = v.id
    `,
    );
  }
  for (const update of updates) {
    emitChange(ctx, { entity: "task", id: update.id, boardId: update.boardId, action: "updated" });
  }
}

export type RestoreResult = { restored: Record<string, number> };

/**
 * Brings back a whole trash batch (the root and everything deleted with it). A standalone child
 * refuses while its parent is still in the trash, and an expired batch cannot be restored.
 */
export async function restoreBatch(
  ctx: Ctx,
  batchId: string,
  opts: { olderThanDays?: number } = {},
): Promise<RestoreResult> {
  const root = parseBatchId(batchId);
  return await tx(ctx, async (ctx) => {
    await lockTrashBatch(ctx, batchId, root);
    const members = await batchMembers(ctx, batchId);
    const total = Object.values(members).reduce((sum, rows) => sum + rows.length, 0);
    const rootRow = await getAny(ctx, root.type, root.id);
    if (!total || !rootRow?.deletedAt || rootRow.deleteBatchId !== batchId) {
      if (root.type === "task" && rootRow?.deletedAt && rootRow.deleteBatchId !== batchId) {
        const ownerBatch = rootRow.deleteBatchId;
        let owner = typeof rootRow.parentTaskId === "string" ? rootRow.parentTaskId : null;
        if (ownerBatch) {
          const parsedOwner = parseBatchId(ownerBatch);
          if (parsedOwner.type === "task") owner = parsedOwner.id;
        }
        const ownerRow = owner ? await getAny(ctx, "task", owner) : null;
        if (ownerRow) {
          const [board] = await ctx.ws
            .select({ key: schema.boards.key })
            .from(schema.boards)
            .where(eq(schema.boards.id, ownerRow.boardId as string))
            .limit(1);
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
    await refuseSupersededOccurrence(ctx, batchId);

    if (root.type === "stage") {
      await assertParentLive(ctx, "board", rootRow.boardId as string, batchId);
    }
    if (root.type === "task") {
      if (rootRow.parentTaskId) {
        await assertParentLive(ctx, "task", rootRow.parentTaskId as string, batchId);
      }
      await assertParentLive(ctx, "board", rootRow.boardId as string, batchId);
    }
    if (root.type === "comment") {
      await assertParentLive(ctx, "task", rootRow.taskId as string, batchId);
      if (!(await restorableComments(ctx, [commentOwnership(rootRow)])).size) {
        throw new ServiceError("forbidden", "You can only restore your own comments.");
      }
    }

    if (root.type === "attachment") {
      await assertParentLive(ctx, "task", rootRow.taskId as string, batchId);
      const R = schema.fileRefs;
      const same = and(eq(R.taskId, rootRow.taskId as string), eq(R.fileId, rootRow.fileId as string));
      const [again] = await ctx.ws
        .select({ id: R.id })
        .from(R)
        .where(and(same, eq(R.place, "task"), isNull(R.deletedAt)))
        .limit(1);
      if (again) throw new ServiceError("conflict", "This file is attached to the task again already");
    }

    const restored: Record<string, number> = {};
    if (members.attachment.length) {
      const ids = members.attachment.map((r) => r.id);
      await ctx.ws
        .update(schema.fileRefs)
        .set({ deletedAt: null, deletedBy: null, deletedByUserId: null, deleteBatchId: null })
        .where(inArray(schema.fileRefs.id, ids));
      restored.attachment = ids.length;
    }
    if (members.comment.length) {
      const ids = members.comment.map((r) => r.id);
      await ctx.ws
        .update(schema.taskComments)
        .set({ deletedAt: null, deletedBy: null, deletedByUserId: null, deleteBatchId: null })
        .where(inArray(schema.taskComments.id, ids));
      const targets = await ctx.ws
        .select({ id: schema.tasks.id, boardId: schema.tasks.boardId })
        .from(schema.taskMentions)
        .innerJoin(schema.tasks, eq(schema.tasks.id, schema.taskMentions.targetTaskId))
        .where(inArray(schema.taskMentions.sourceCommentId, ids))
        .orderBy(sql`${schema.tasks.id} collate "C" asc`);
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
      await ctx.ws
        .update(schema.tasks)
        .set({ deletedAt: null, deletedBy: null, deletedByUserId: null, deleteBatchId: null })
        .where(inArray(schema.tasks.id, ids));
      restored.task = ids.length;
    }
    if (members.stage.length) {
      const ids = members.stage.map((r) => r.id);
      await ctx.ws
        .update(schema.boardStages)
        .set({ deletedAt: null, deletedBy: null, deletedByUserId: null, deleteBatchId: null })
        .where(inArray(schema.boardStages.id, ids));
      restored.stage = ids.length;
    }
    if (members.board.length) {
      const ids = members.board.map((r) => r.id);
      await ctx.ws
        .update(schema.boards)
        .set({ deletedAt: null, deletedBy: null, deletedByUserId: null, deleteBatchId: null })
        .where(inArray(schema.boards.id, ids));
      await ctx.ws
        .update(schema.boards)
        .set({ position: await nextBoardPosition(ctx) })
        .where(inArray(schema.boards.id, ids));
      restored.board = ids.length;
    }

    await restoreTaskStages(ctx, members.task);
    if (members.task.length) {
      const restoredTaskIds = members.task.map((r) => r.id);
      await pruneRestoredDependencyCycles(ctx, restoredTaskIds);
      await emitDependencyNeighborUpdates(ctx, restoredTaskIds);
    }
    for (const row of members.comment) {
      await closeQuestionsAnsweredBy(ctx, {
        id: row.id,
        taskId: row.taskId as string,
        createdAt: row.createdAt as string,
        authorLabel: row.authorLabel as string | null,
        authorUserId: row.authorUserId as string | null,
        needsAnswer: Boolean(row.needsAnswer),
      });
    }

    const activityRows: NewRow<typeof schema.taskActivity>[] = [];
    const addActivity = (entry: {
      taskId?: string | null;
      boardId?: string | null;
      action: string;
      details?: Record<string, unknown> | null;
    }) => {
      activityRows.push({
        id: randomUUID(),
        taskId: entry.taskId ?? null,
        boardId: entry.boardId ?? null,
        action: entry.action,
        actor: ctx.actor,
        userId: ctx.userId,
        details: entry.details ?? null,
        batchId: null,
        at: ctx.now().toISOString(),
      });
    };
    for (const row of members.board) {
      emitChange(ctx, { entity: "board", id: row.id, boardId: row.id, action: "restored" });
      addActivity({ boardId: row.id, action: "board.restored" });
    }
    for (const row of members.stage) {
      emitChange(ctx, { entity: "stage", id: row.id, boardId: row.boardId as string, action: "restored" });
      addActivity({
        boardId: row.boardId as string,
        action: "board_stage.restored",
        details: { name: row.name },
      });
    }
    for (const row of members.task) {
      emitChange(ctx, { entity: "task", id: row.id, boardId: row.boardId as string, action: "restored" });
      addActivity({
        taskId: row.id,
        boardId: row.boardId as string,
        action: "task.restored",
      });
    }
    const commentTaskIds = [
      ...new Set([...members.comment, ...members.attachment].map((row) => row.taskId as string)),
    ];
    const taskBoardById = new Map<string, string>();
    for (const chunk of chunks(commentTaskIds)) {
      const tasks = await ctx.ws
        .select({ id: schema.tasks.id, boardId: schema.tasks.boardId })
        .from(schema.tasks)
        .where(inArray(schema.tasks.id, chunk));
      for (const task of tasks) taskBoardById.set(task.id, task.boardId);
    }
    for (const row of members.comment) {
      const boardId = taskBoardById.get(row.taskId as string) ?? null;
      emitChange(ctx, { entity: "comment", id: row.id, boardId, action: "restored" });
      addActivity({
        taskId: row.taskId as string,
        boardId,
        action: "task_comment.restored",
        details: { commentId: row.id, body: row.body },
      });
    }
    for (const row of members.attachment) {
      const taskId = row.taskId as string;
      const boardId = taskBoardById.get(taskId) ?? null;
      emitChange(ctx, { entity: "task", id: taskId, boardId, action: "updated" });
      const details = { attachmentId: row.id, fileId: row.fileId, name: row.name, size: row.size };
      addActivity({ taskId, boardId, action: "task.attachment_restored", details });
    }
    await insertMany(ctx, schema.taskActivity, activityRows);
    return { restored };
  });
}

const commentOwnership = (row: AnyRow) => ({
  id: row.id,
  authorUserId: (row.authorUserId as string | null) ?? null,
  authorLabel: (row.authorLabel as string | null) ?? null,
  deletedByUserId: (row.deletedByUserId as string | null) ?? null,
});

export type TrashItem = {
  type: TrashType;
  id: string;
  label: string;
  deletedAt: string;
  deletedBy: string;
  batchId: string;
  canRestore: boolean;
  /** Of a task, or of the task a comment or an attachment is on. */
  identifier: string | null;
  /** The title of the task a comment or an attachment is on. */
  taskTitle: string | null;
  /** The board of all but a board. It may be in the trash itself. */
  boardName: string | null;
};

export async function listTrash(
  ctx: Ctx,
  opts: { limit?: number; offset?: number; type?: TrashType } = {},
): Promise<{ items: TrashItem[]; total: number }> {
  return await snapshot(ctx, (ctx) => readTrash(ctx, opts));
}

async function readTrash(
  ctx: Ctx,
  opts: { limit?: number; offset?: number; type?: TrashType },
): Promise<{ items: TrashItem[]; total: number }> {
  const types = opts.type ? [opts.type] : [...TRASH_TYPES];
  const items: TrashItem[] = [];
  const nowhere = { identifier: null, taskTitle: null, boardName: null };

  const boardsRows = types.includes("board")
    ? ((await ctx.ws
        .select()
        .from(schema.boards)
        .where(
          and(
            isNotNull(schema.boards.deletedAt),
            sql`${schema.boards.deleteBatchId} = 'board:' || ${schema.boards.id}`,
          ),
        )) as unknown as TrashRootRow[])
    : [];
  for (const row of boardsRows) {
    items.push({
      type: "board",
      id: row.id,
      label: labelOf("board", row),
      deletedAt: row.deletedAt,
      deletedBy: row.deletedBy ?? "",
      batchId: batchIdOf("board", row.id),
      canRestore: true,
      ...nowhere,
    });
  }

  const stageRows = types.includes("stage")
    ? ((await ctx.ws
        .select()
        .from(schema.boardStages)
        .where(
          and(
            isNotNull(schema.boardStages.deletedAt),
            sql`${schema.boardStages.deleteBatchId} = 'stage:' || ${schema.boardStages.id}`,
          ),
        )) as unknown as TrashRootRow[])
    : [];
  for (const row of stageRows) {
    items.push({
      type: "stage",
      id: row.id,
      label: labelOf("stage", row),
      deletedAt: row.deletedAt,
      deletedBy: row.deletedBy ?? "",
      batchId: batchIdOf("stage", row.id),
      canRestore: true,
      ...nowhere,
    });
  }

  const taskRows = types.includes("task")
    ? ((await ctx.ws
        .select()
        .from(schema.tasks)
        .where(
          and(
            isNotNull(schema.tasks.deletedAt),
            sql`${schema.tasks.deleteBatchId} = 'task:' || ${schema.tasks.id}`,
          ),
        )) as unknown as TrashRootRow[])
    : [];
  for (const row of taskRows) {
    items.push({
      type: "task",
      id: row.id,
      label: labelOf("task", row),
      deletedAt: row.deletedAt,
      deletedBy: row.deletedBy ?? "",
      batchId: batchIdOf("task", row.id),
      canRestore: true,
      ...nowhere,
    });
  }

  const commentRows = types.includes("comment")
    ? ((await ctx.ws
        .select()
        .from(schema.taskComments)
        .where(
          and(
            isNotNull(schema.taskComments.deletedAt),
            sql`${schema.taskComments.deleteBatchId} = 'comment:' || ${schema.taskComments.id}`,
          ),
        )) as unknown as TrashRootRow[])
    : [];
  for (const row of commentRows) {
    items.push({
      type: "comment",
      id: row.id,
      label: labelOf("comment", row),
      deletedAt: row.deletedAt,
      deletedBy: row.deletedBy ?? "",
      batchId: batchIdOf("comment", row.id),
      canRestore: false,
      ...nowhere,
    });
  }

  const attachmentRows = types.includes("attachment")
    ? ((await ctx.ws
        .select({ ...getTableColumns(schema.fileRefs), name: schema.files.name })
        .from(schema.fileRefs)
        .innerJoin(schema.files, eq(schema.files.id, schema.fileRefs.fileId))
        .where(isNotNull(schema.fileRefs.deletedAt))) as unknown as TrashRootRow[])
    : [];
  for (const row of attachmentRows) {
    items.push({
      type: "attachment",
      id: row.id,
      label: labelOf("attachment", row),
      deletedAt: row.deletedAt,
      deletedBy: row.deletedBy ?? "",
      batchId: batchIdOf("attachment", row.id),
      canRestore: true,
      ...nowhere,
    });
  }

  items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt) || a.id.localeCompare(b.id));
  const total = items.length;
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const limit = Math.max(1, Math.floor(opts.limit ?? 50));
  const page = items.slice(offset, offset + limit);
  // Only the comments on this page need their writers looked up.
  const shown = new Set(page.filter((item) => item.type === "comment").map((item) => item.id));
  const comments = commentRows.filter((row) => shown.has(row.id)).map(commentOwnership);
  const restorable = new Set([...(await restorableComments(ctx, comments))].map(({ id }) => id));
  for (const item of page) if (restorable.has(item.id)) item.canRestore = true;
  await addPlaces(ctx, page, {
    stage: stageRows,
    task: taskRows,
    comment: commentRows,
    attachment: attachmentRows,
  });
  return { items: page, total };
}

/** Says where the items of one page belong; what they belong to may be in the trash as well. */
async function addPlaces(
  ctx: Ctx,
  page: TrashItem[],
  rows: Record<Exclude<TrashType, "board">, AnyRow[]>,
): Promise<void> {
  const shownOf = (type: Exclude<TrashType, "board">) => {
    const byId = new Map(page.filter((item) => item.type === type).map((item) => [item.id, item]));
    return rows[type].flatMap((row) => {
      const item = byId.get(row.id);
      return item ? [{ item, row }] : [];
    });
  };
  const onTasks = [...shownOf("comment"), ...shownOf("attachment")];
  const { tasks, boards } = schema;
  const taskIds = [...new Set(onTasks.map(({ row }) => row.taskId as string))];
  const taskById = new Map<string, Pick<typeof tasks.$inferSelect, "title" | "number" | "boardId">>();
  for (const chunk of chunks(taskIds)) {
    const found = await ctx.ws
      .select({ id: tasks.id, title: tasks.title, number: tasks.number, boardId: tasks.boardId })
      .from(tasks)
      .where(inArray(tasks.id, chunk));
    for (const { id, ...task } of found) taskById.set(id, task);
  }
  const placed = [
    ...shownOf("stage").map(({ item, row }) => ({ item, boardId: row.boardId as string, number: null })),
    ...shownOf("task").map(({ item, row }) => ({
      item,
      boardId: row.boardId as string,
      number: row.number as number,
    })),
    ...onTasks.flatMap(({ item, row }) => {
      const task = taskById.get(row.taskId as string);
      if (!task) return [];
      item.taskTitle = taskLabel(task.title);
      return [{ item, boardId: task.boardId, number: task.number }];
    }),
  ];
  const boardById = new Map<string, { key: string; name: string }>();
  for (const chunk of chunks([...new Set(placed.map(({ boardId }) => boardId))])) {
    const found = await ctx.ws
      .select({ id: boards.id, key: boards.key, name: boards.name })
      .from(boards)
      .where(inArray(boards.id, chunk));
    for (const { id, ...board } of found) boardById.set(id, board);
  }
  for (const { item, boardId, number } of placed) {
    const board = boardById.get(boardId);
    if (!board) continue;
    item.boardName = board.name;
    if (number !== null) item.identifier = taskIdentifierOf(board.key, number);
  }
}

/** Trash batches with a row deleted before `cutoff`, and the boards they are on. */
async function expiredBatches(ctx: Ctx, cutoff: string): Promise<{ batchIds: string[]; boardIds: string[] }> {
  const batchIds = new Set<string>();
  const boardIds = new Set<string>();
  const collect = (rows: { batchId: string | null; boardId: string }[]) => {
    for (const row of rows) {
      if (!row.batchId) continue;
      batchIds.add(row.batchId);
      boardIds.add(row.boardId);
    }
  };
  const { boards, boardStages, tasks, taskComments, fileRefs } = schema;
  collect(
    await ctx.ws
      .select({ batchId: boards.deleteBatchId, boardId: boards.id })
      .from(boards)
      .where(and(isNotNull(boards.deletedAt), sql`${boards.deletedAt} < ${cutoff}`)),
  );
  collect(
    await ctx.ws
      .select({ batchId: boardStages.deleteBatchId, boardId: boardStages.boardId })
      .from(boardStages)
      .where(and(isNotNull(boardStages.deletedAt), sql`${boardStages.deletedAt} < ${cutoff}`)),
  );
  collect(
    await ctx.ws
      .select({ batchId: tasks.deleteBatchId, boardId: tasks.boardId })
      .from(tasks)
      .where(and(isNotNull(tasks.deletedAt), sql`${tasks.deletedAt} < ${cutoff}`)),
  );
  collect(
    await ctx.ws
      .select({ batchId: taskComments.deleteBatchId, boardId: tasks.boardId })
      .from(taskComments)
      .innerJoin(tasks, eq(tasks.id, taskComments.taskId))
      .where(and(isNotNull(taskComments.deletedAt), sql`${taskComments.deletedAt} < ${cutoff}`)),
  );
  collect(
    await ctx.ws
      .select({ batchId: fileRefs.deleteBatchId, boardId: tasks.boardId })
      .from(fileRefs)
      .innerJoin(tasks, eq(tasks.id, fileRefs.taskId))
      .where(and(isNotNull(fileRefs.deletedAt), sql`${fileRefs.deletedAt} < ${cutoff}`)),
  );
  return { batchIds: [...batchIds], boardIds: [...boardIds] };
}

/**
 * Deletes tasks for good with all that belongs to them. Their history goes too, which has no reference
 * to them that would do it.
 */
export async function deleteTasksForGood(ctx: Ctx, ids: string[]): Promise<void> {
  for (const chunk of chunks(ids)) {
    await ctx.ws.delete(schema.tasks).where(inArray(schema.tasks.id, chunk));
    await ctx.ws.delete(schema.taskActivity).where(inArray(schema.taskActivity.taskId, chunk));
  }
}

/** Hard-deletes every trash batch whose rows were deleted more than `olderThanDays` ago. */
export async function purgeTrash(ctx: Ctx, olderThanDays = DEFAULT_TRASH_DAYS): Promise<number> {
  return await tx(ctx, async (ctx) => {
    await purgeIdempotencyKeys(ctx);
    const cutoff = new Date(ctx.now().getTime() - olderThanDays * DAY_MS).toISOString();
    const { boardIds } = await expiredBatches(ctx, cutoff);
    if (!boardIds.length) return 0;
    await lockBoards(ctx, boardIds, "exclusive");
    // Read again: some of it may have been restored or moved to another board meanwhile.
    const expired = await expiredBatches(ctx, cutoff);
    if (expired.boardIds.some((id) => !boardIds.includes(id))) throw new StartOver();
    const { batchIds } = expired;
    if (!batchIds.length) return 0;

    const boardsRows = (await ctx.ws
      .select()
      .from(schema.boards)
      .where(inArray(schema.boards.deleteBatchId, batchIds))) as unknown as AnyRow[];
    const stageRows = (await ctx.ws
      .select()
      .from(schema.boardStages)
      .where(inArray(schema.boardStages.deleteBatchId, batchIds))) as unknown as AnyRow[];
    const taskRows = (await ctx.ws
      .select()
      .from(schema.tasks)
      .where(inArray(schema.tasks.deleteBatchId, batchIds))) as unknown as AnyRow[];
    const commentRows = (await ctx.ws
      .select()
      .from(schema.taskComments)
      .where(inArray(schema.taskComments.deleteBatchId, batchIds))) as unknown as AnyRow[];

    const commentTaskIds = [...new Set(commentRows.map((r) => r.taskId as string))];
    const taskBoard = new Map<string, string>();
    if (commentTaskIds.length) {
      for (const task of await ctx.ws
        .select({ id: schema.tasks.id, boardId: schema.tasks.boardId })
        .from(schema.tasks)
        .where(inArray(schema.tasks.id, commentTaskIds))) {
        taskBoard.set(task.id, task.boardId);
      }
    }

    for (const board of boardsRows) {
      await ctx.ws
        .insert(schema.retiredBoardKeys)
        .values({
          key: String(board.key).toUpperCase(),
          boardId: board.id,
          retiredAt: ctx.now().toISOString(),
        })
        .onConflictDoNothing();
    }

    // Only the attachments: the clean-up removes their files once nothing else uses them.
    const attachments = await ctx.ws
      .delete(schema.fileRefs)
      .where(inArray(schema.fileRefs.deleteBatchId, batchIds));
    if (commentRows.length) {
      await ctx.ws.delete(schema.taskComments).where(inArray(schema.taskComments.deleteBatchId, batchIds));
    }
    await deleteTasksForGood(
      ctx,
      taskRows.map((row) => row.id),
    );
    if (stageRows.length) {
      await ctx.ws.delete(schema.boardStages).where(inArray(schema.boardStages.deleteBatchId, batchIds));
    }
    if (boardsRows.length) {
      await ctx.ws.delete(schema.boards).where(inArray(schema.boards.deleteBatchId, batchIds));
    }
    if (boardsRows.length) {
      await ctx.ws.delete(schema.taskActivity).where(
        inArray(
          schema.taskActivity.boardId,
          boardsRows.map((row) => row.id),
        ),
      );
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
    const others = boardsRows.length + stageRows.length + taskRows.length + commentRows.length;
    return others + (attachments.rowCount ?? 0);
  });
}
