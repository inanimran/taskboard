import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { type Ctx, emitChange, tx } from "../ctx";
import type { NewRow } from "../workspaceDb";
import { logActivity } from "./activity";
import { onReadableBoard } from "./boardAccess";
import { type BoardStage, requireBoard } from "./boards";
import { type BoardLock, lockBoard, lockBoards } from "./locks";
import { type BatchOp, diff } from "./shared";
import { batchIdOf, restoreBatch, softDelete } from "./trash";
import { shownColumns } from "./util";

const S = schema.boardStages;
const A = schema.tasks;
const liveStage = isNull(S.deletedAt);

export async function getStage(ctx: Ctx, id: string): Promise<BoardStage | null> {
  const [row] = await ctx.ws
    .select(shownColumns(S))
    .from(S)
    .where(and(eq(S.id, id), liveStage))
    .limit(1);
  return row ?? null;
}

async function requireStage(ctx: Ctx, id: string): Promise<BoardStage> {
  const stage = await getStage(ctx, id);
  if (!stage) throw new ServiceError("not_found", "Stage not found");
  return stage;
}

/** Locks a stage's board and returns the stage as it is now. */
async function lockStage(ctx: Ctx, id: string, lock: BoardLock): Promise<BoardStage> {
  await lockBoards(ctx, [(await requireStage(ctx, id)).boardId], lock);
  return await requireStage(ctx, id);
}

/** Live stages of a board in column order. */
export async function listStages(ctx: Ctx, idOrKey: string): Promise<BoardStage[]> {
  const board = await requireBoard(ctx, idOrKey);
  return await ctx.ws
    .select(shownColumns(S))
    .from(S)
    .where(and(eq(S.boardId, board.id), liveStage))
    .orderBy(asc(S.position), asc(S.createdAt));
}

/** The names of the live stages of several boards by stage id, in one query. */
export async function stageNamesOf(ctx: Ctx, boardIds: readonly string[]): Promise<Map<string, string>> {
  if (!boardIds.length) return new Map();
  const rows = await ctx.ws
    .select({ id: S.id, name: S.name })
    .from(S)
    .where(and(inArray(S.boardId, [...new Set(boardIds)]), liveStage, onReadableBoard(ctx, S.boardId)));
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** The live stage of a board whose name matches (case-insensitive, trimmed), or null. */
export async function findStageByName(ctx: Ctx, boardId: string, name: string): Promise<BoardStage | null> {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return null;
  return (await listStages(ctx, boardId)).find((stage) => stage.name.trim().toLowerCase() === wanted) ?? null;
}

export type NewStageInput = { name: string; color?: string | null; position?: number };

export async function createStage(ctx: Ctx, idOrKey: string, input: NewStageInput): Promise<BoardStage> {
  return await tx(ctx, async (ctx) => {
    const board = await lockBoard(ctx, idOrKey, "change");
    const boardId = board.id;
    const nowIso = ctx.now().toISOString();
    const id = randomUUID();
    let position = input.position;
    if (position === undefined) {
      const [row] = await ctx.ws
        .select({ position: sql<number>`coalesce(max(${S.position}), 0)` })
        .from(S)
        .where(and(eq(S.boardId, boardId), liveStage))
        .limit(1);
      position = Number(row?.position ?? 0) + 1000;
    }
    await ctx.ws.insert(S).values({
      id,
      boardId,
      name: input.name.trim() || "Untitled stage",
      color: input.color?.trim() || null,
      position,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const stage = await requireStage(ctx, id);
    emitChange(ctx, { entity: "stage", id, boardId, action: "created" });
    await logActivity(ctx, { boardId, action: "board_stage.created", details: { name: stage.name } });
    return stage;
  });
}

export type StagePatch = { name?: string | null; color?: string | null };

export async function updateStage(ctx: Ctx, id: string, patch: StagePatch): Promise<BoardStage> {
  return await tx(ctx, async (ctx) => {
    const before = await lockStage(ctx, id, "change");
    const values: Partial<NewRow<typeof S>> = {};
    if (patch.name !== undefined) values.name = patch.name?.trim() || "Untitled stage";
    if (patch.color !== undefined) values.color = patch.color?.trim() || null;
    if (Object.keys(values).length) {
      values.updatedAt = ctx.now().toISOString();
      await ctx.ws.update(S).set(values).where(eq(S.id, id));
    }
    const after = await requireStage(ctx, id);
    const changes = diff(before, after);
    if (Object.keys(changes).length) {
      emitChange(ctx, { entity: "stage", id, boardId: after.boardId, action: "updated" });
      await logActivity(ctx, {
        boardId: after.boardId,
        action: "board_stage.updated",
        details: { changes },
      });
    }
    return after;
  });
}

export async function reorderStages(ctx: Ctx, idOrKey: string, ids: string[]): Promise<BoardStage[]> {
  return await tx(ctx, async (ctx) => {
    const board = await lockBoard(ctx, idOrKey, "change");
    const boardId = board.id;
    const live = await ctx.ws
      .select()
      .from(S)
      .where(and(eq(S.boardId, boardId), liveStage))
      .orderBy(asc(S.position), asc(S.createdAt));
    const known = new Set(live.map((s) => s.id));
    const wanted = [...new Set(ids)];
    if (wanted.length !== ids.length || wanted.length !== known.size || wanted.some((id) => !known.has(id))) {
      throw new ServiceError("invalid", "the list must contain every stage of the board exactly once");
    }
    const nowIso = ctx.now().toISOString();
    for (const [i, id] of wanted.entries()) {
      await ctx.ws
        .update(S)
        .set({ position: (i + 1) * 1000, updatedAt: nowIso })
        .where(eq(S.id, id));
    }
    for (const id of wanted) emitChange(ctx, { entity: "stage", id, boardId, action: "reordered" });
    await logActivity(ctx, { boardId, action: "board_stage.reordered", details: { ids: wanted } });
    return await listStages(ctx, boardId);
  });
}

export type DeleteStageOptions = { moveTo?: string | null };
export type DeleteStageResult = {
  deleted: true;
  movedTasks: number;
  movedTasksTo: string | null;
  batchId: string;
};

/**
 * Soft-deletes a stage after moving its tasks to another stage (the first remaining stage when
 * `moveTo` is omitted). The last live stage of a board is refused. The moves are recorded in a task
 * batch so the undo restores the column and puts each card back.
 */
export async function deleteStage(
  ctx: Ctx,
  id: string,
  opts: DeleteStageOptions = {},
): Promise<DeleteStageResult> {
  return await tx(ctx, async (ctx) => {
    const stage = await lockStage(ctx, id, "exclusive");
    const live = await ctx.ws
      .select()
      .from(S)
      .where(and(eq(S.boardId, stage.boardId), liveStage))
      .orderBy(asc(S.position), asc(S.createdAt));
    if (live.length <= 1) {
      throw new ServiceError("conflict", "A board needs at least one stage. Add another stage first.");
    }
    const fallback = opts.moveTo ?? live.find((s) => s.id !== id)?.id;
    if (!fallback)
      throw new ServiceError("conflict", "A board needs at least one stage. Add another stage first.");
    if (fallback === id) throw new ServiceError("invalid", "moveTo: choose a different stage");
    const target = await getStage(ctx, fallback);
    if (!target) throw new ServiceError("not_found", `moveTo: no stage ${fallback}`);
    if (target.boardId !== stage.boardId) {
      throw new ServiceError("invalid", "moveTo: that stage belongs to another board");
    }

    const moved = await ctx.ws
      .select({ id: A.id, position: A.position })
      .from(A)
      .where(and(eq(A.stageId, id), isNull(A.deletedAt)))
      .orderBy(asc(A.position), asc(A.createdAt), sql`${A.id} collate "C" asc`);
    const nowIso = ctx.now().toISOString();
    const batchId = randomUUID();
    const ops: BatchOp[] = [];
    if (moved.length) {
      const [last] = await ctx.ws
        .select({ position: sql<number>`coalesce(max(${A.position}), 0)` })
        .from(A)
        .where(and(eq(A.stageId, fallback), isNull(A.deletedAt), isNull(A.parentTaskId)))
        .limit(1);
      const start = Number(last?.position ?? 0);
      for (const [index, task] of moved.entries()) {
        const position = start + (index + 1) * 1000;
        await ctx.ws
          .update(A)
          .set({ stageId: fallback, position, updatedAt: nowIso })
          .where(eq(A.id, task.id));
        emitChange(ctx, { entity: "task", id: task.id, boardId: stage.boardId, action: "updated" });
        ops.push({
          taskId: task.id,
          field: "__stage_delete_move",
          from: { stageId: id, boardId: stage.boardId, position: task.position },
          to: { stageId: fallback, position },
        });
      }
    }
    await softDelete(ctx, "stage", id);
    const [deletedRow] = await ctx.ws.select({ deletedAt: S.deletedAt }).from(S).where(eq(S.id, id)).limit(1);
    const deletedAt = deletedRow?.deletedAt ?? null;
    ops.push({
      taskId: id,
      field: "__stage_restore",
      from: deletedAt,
      to: batchIdOf("stage", id),
    });
    await ctx.ws
      .insert(schema.taskBatches)
      .values({ id: batchId, actor: ctx.actor, userId: ctx.userId, ops, createdAt: nowIso });
    await logActivity(ctx, {
      boardId: stage.boardId,
      action: "board_stage.deleted",
      batchId,
      details: { name: stage.name, movedTasks: moved.length, movedTasksTo: fallback },
    });
    return { deleted: true, movedTasks: moved.length, movedTasksTo: fallback, batchId };
  });
}

export async function restoreStage(ctx: Ctx, id: string) {
  return await tx(ctx, async (ctx) => await restoreBatch(ctx, batchIdOf("stage", id)));
}
