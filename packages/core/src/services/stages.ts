import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { type Ctx, emitChange, tx } from "../ctx";
import { logActivity } from "./activity";
import { type BoardStage, requireBoard } from "./boards";
import { type BatchOp, diff } from "./shared";
import { batchIdOf, restoreBatch, softDelete } from "./trash";

const S = schema.boardStages;
const A = schema.tasks;
const liveStage = isNull(S.deletedAt);

export function getStage(ctx: Ctx, id: string): BoardStage | null {
  return (
    ctx.db
      .select()
      .from(S)
      .where(and(eq(S.id, id), liveStage))
      .get() ?? null
  );
}

function requireStage(ctx: Ctx, id: string): BoardStage {
  const stage = getStage(ctx, id);
  if (!stage) throw new ServiceError("not_found", "Stage not found");
  return stage;
}

/** Live stages of a board in column order. */
export function listStages(ctx: Ctx, idOrKey: string): BoardStage[] {
  const board = requireBoard(ctx, idOrKey);
  return ctx.db
    .select()
    .from(S)
    .where(and(eq(S.boardId, board.id), liveStage))
    .orderBy(asc(S.position), asc(S.createdAt))
    .all();
}

/** The live stage of a board whose name matches (case-insensitive, trimmed), or null. */
export function findStageByName(ctx: Ctx, boardId: string, name: string): BoardStage | null {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return null;
  return listStages(ctx, boardId).find((stage) => stage.name.trim().toLowerCase() === wanted) ?? null;
}

export type NewStageInput = { name: string; color?: string | null; position?: number };

export function createStage(ctx: Ctx, idOrKey: string, input: NewStageInput): BoardStage {
  return tx(ctx, () => {
    const board = requireBoard(ctx, idOrKey);
    const boardId = board.id;
    const nowIso = ctx.now().toISOString();
    const id = randomUUID();
    let position = input.position;
    if (position === undefined) {
      const row = ctx.db
        .select({ position: sql<number>`coalesce(max(${S.position}), 0)` })
        .from(S)
        .where(and(eq(S.boardId, boardId), liveStage))
        .get();
      position = (row?.position ?? 0) + 1000;
    }
    ctx.db
      .insert(S)
      .values({
        id,
        boardId,
        name: input.name.trim() || "Untitled stage",
        color: input.color?.trim() || null,
        position,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
    const stage = requireStage(ctx, id);
    emitChange(ctx, { entity: "stage", id, boardId, action: "created" });
    logActivity(ctx, { boardId, action: "board_stage.created", details: { name: stage.name } });
    return stage;
  });
}

export type StagePatch = { name?: string | null; color?: string | null };

export function updateStage(ctx: Ctx, id: string, patch: StagePatch): BoardStage {
  return tx(ctx, () => {
    const before = requireStage(ctx, id);
    const values: Partial<typeof S.$inferInsert> = {};
    if (patch.name !== undefined) values.name = patch.name?.trim() || "Untitled stage";
    if (patch.color !== undefined) values.color = patch.color?.trim() || null;
    if (Object.keys(values).length) {
      values.updatedAt = ctx.now().toISOString();
      ctx.db.update(S).set(values).where(eq(S.id, id)).run();
    }
    const after = requireStage(ctx, id);
    const changes = diff(before, after);
    if (Object.keys(changes).length) {
      emitChange(ctx, { entity: "stage", id, boardId: after.boardId, action: "updated" });
      logActivity(ctx, {
        boardId: after.boardId,
        action: "board_stage.updated",
        details: { changes },
      });
    }
    return after;
  });
}

export function reorderStages(ctx: Ctx, idOrKey: string, ids: string[]): BoardStage[] {
  return tx(ctx, () => {
    const board = requireBoard(ctx, idOrKey);
    const boardId = board.id;
    const live = ctx.db
      .select()
      .from(S)
      .where(and(eq(S.boardId, boardId), liveStage))
      .orderBy(asc(S.position), asc(S.createdAt))
      .all();
    const known = new Set(live.map((s) => s.id));
    const wanted = [...new Set(ids)];
    if (wanted.length !== ids.length || wanted.length !== known.size || wanted.some((id) => !known.has(id))) {
      throw new ServiceError("invalid", "the list must contain every stage of the board exactly once");
    }
    const nowIso = ctx.now().toISOString();
    wanted.forEach((id, i) => {
      ctx.db
        .update(S)
        .set({ position: (i + 1) * 1000, updatedAt: nowIso })
        .where(eq(S.id, id))
        .run();
    });
    for (const id of wanted) emitChange(ctx, { entity: "stage", id, boardId, action: "reordered" });
    logActivity(ctx, { boardId, action: "board_stage.reordered", details: { ids: wanted } });
    return listStages(ctx, boardId);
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
export function deleteStage(ctx: Ctx, id: string, opts: DeleteStageOptions = {}): DeleteStageResult {
  return tx(ctx, () => {
    const stage = requireStage(ctx, id);
    const live = ctx.db
      .select()
      .from(S)
      .where(and(eq(S.boardId, stage.boardId), liveStage))
      .orderBy(asc(S.position), asc(S.createdAt))
      .all();
    if (live.length <= 1) {
      throw new ServiceError("conflict", "A board needs at least one stage. Add another stage first.");
    }
    const fallback = opts.moveTo ?? live.find((s) => s.id !== id)?.id;
    if (!fallback)
      throw new ServiceError("conflict", "A board needs at least one stage. Add another stage first.");
    if (fallback === id) throw new ServiceError("invalid", "moveTo: choose a different stage");
    const target = getStage(ctx, fallback);
    if (!target) throw new ServiceError("not_found", `moveTo: no stage ${fallback}`);
    if (target.boardId !== stage.boardId) {
      throw new ServiceError("invalid", "moveTo: that stage belongs to another board");
    }

    const moved = ctx.db
      .select({ id: A.id, position: A.position })
      .from(A)
      .where(and(eq(A.stageId, id), isNull(A.deletedAt)))
      .orderBy(asc(A.position), asc(A.createdAt), asc(A.id))
      .all();
    const nowIso = ctx.now().toISOString();
    const batchId = randomUUID();
    const ops: BatchOp[] = [];
    if (moved.length) {
      const last = ctx.db
        .select({ position: sql<number>`coalesce(max(${A.position}), 0)` })
        .from(A)
        .where(and(eq(A.stageId, fallback), isNull(A.deletedAt), isNull(A.parentTaskId)))
        .get();
      const start = Number(last?.position ?? 0);
      moved.forEach((task, index) => {
        const position = start + (index + 1) * 1000;
        ctx.db
          .update(A)
          .set({ stageId: fallback, position, updatedAt: nowIso })
          .where(eq(A.id, task.id))
          .run();
        emitChange(ctx, { entity: "task", id: task.id, boardId: stage.boardId, action: "updated" });
        ops.push({
          taskId: task.id,
          field: "__stage_delete_move",
          from: { stageId: id, boardId: stage.boardId, position: task.position },
          to: { stageId: fallback, position },
        });
      });
    }
    softDelete(ctx, "stage", id);
    const deletedAt =
      ctx.db.select({ deletedAt: S.deletedAt }).from(S).where(eq(S.id, id)).get()?.deletedAt ?? null;
    ops.push({
      taskId: id,
      field: "__stage_restore",
      from: deletedAt,
      to: batchIdOf("stage", id),
    });
    ctx.db.insert(schema.taskBatches).values({ id: batchId, actor: ctx.actor, ops, createdAt: nowIso }).run();
    logActivity(ctx, {
      boardId: stage.boardId,
      action: "board_stage.deleted",
      batchId,
      details: { name: stage.name, movedTasks: moved.length, movedTasksTo: fallback },
    });
    return { deleted: true, movedTasks: moved.length, movedTasksTo: fallback, batchId };
  });
}

export function restoreStage(ctx: Ctx, id: string) {
  return tx(ctx, () => restoreBatch(ctx, batchIdOf("stage", id)));
}
