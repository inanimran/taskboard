import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { type Ctx, emitChange, tx } from "../ctx";
import type { NewRow } from "../workspaceDb";
import { logActivities, logActivity } from "./activity";
import { requireBoard } from "./boards";
import { type BoardLock, lockBoard, lockBoards, lockTask } from "./locks";
import { diff, type Task, taskDto } from "./shared";
import { chunks, insertMany, shownColumns } from "./util";

export type Label = Omit<typeof schema.labels.$inferSelect, "workspaceId">;

const L = schema.labels;

async function getLabel(ctx: Ctx, id: string): Promise<Label | null> {
  const [row] = await ctx.ws.select(shownColumns(L)).from(L).where(eq(L.id, id)).limit(1);
  return row ?? null;
}

async function requireLabel(ctx: Ctx, id: string): Promise<Label> {
  const label = await getLabel(ctx, id);
  if (!label) throw new ServiceError("not_found", "Label not found");
  return label;
}

/** Locks a label's board and returns the label as it is now. */
async function lockLabel(ctx: Ctx, id: string, lock: BoardLock): Promise<Label> {
  await lockBoards(ctx, [(await requireLabel(ctx, id)).boardId], lock);
  return await requireLabel(ctx, id);
}

function cleanName(name: string | null | undefined): string {
  const text = name?.trim() ?? "";
  if (!text) throw new ServiceError("invalid", "Label name is required");
  if (text.length > 100) throw new ServiceError("invalid", "Label name: at most 100 characters");
  return text;
}

export async function listLabels(ctx: Ctx, idOrKey: string): Promise<Label[]> {
  const board = await requireBoard(ctx, idOrKey);
  return await ctx.ws
    .select(shownColumns(L))
    .from(L)
    .where(eq(L.boardId, board.id))
    .orderBy(asc(L.position), sql`${L.name} collate "C" asc`, sql`${L.id} collate "C" asc`);
}

export type NewLabelInput = { name: string; color?: string | null };

export async function createLabel(ctx: Ctx, idOrKey: string, input: NewLabelInput): Promise<Label> {
  return await tx(ctx, async (ctx) => {
    const boardId = (await lockBoard(ctx, idOrKey, "change")).id;
    const name = cleanName(input.name);
    const [duplicate] = await ctx.ws
      .select({ id: L.id })
      .from(L)
      .where(and(eq(L.boardId, boardId), sql`lower(${L.name}) = lower(${name})`))
      .limit(1);
    if (duplicate) {
      throw new ServiceError("conflict", "label: a label with that name already exists on this board");
    }
    const [max] = await ctx.ws
      .select({ position: sql<number>`coalesce(max(${L.position}), 0)` })
      .from(L)
      .where(eq(L.boardId, boardId))
      .limit(1);
    const nowIso = ctx.now().toISOString();
    const id = randomUUID();
    await ctx.ws.insert(L).values({
      id,
      boardId,
      name,
      color: input.color?.trim() || null,
      position: Number(max?.position ?? 0) + 1000,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const label = await requireLabel(ctx, id);
    emitChange(ctx, { entity: "label", id, boardId, action: "created" });
    await logActivity(ctx, { boardId, action: "label.created", details: { name } });
    return label;
  });
}

export type LabelPatch = { name?: string | null; color?: string | null };

export async function updateLabel(ctx: Ctx, id: string, patch: LabelPatch): Promise<Label> {
  return await tx(ctx, async (ctx) => {
    const before = await lockLabel(ctx, id, "change");
    const values: Partial<NewRow<typeof L>> = {};
    if (patch.name !== undefined) {
      const name = cleanName(patch.name);
      const [duplicate] = await ctx.ws
        .select({ id: L.id })
        .from(L)
        .where(and(eq(L.boardId, before.boardId), sql`lower(${L.name}) = lower(${name})`, ne(L.id, id)))
        .limit(1);
      if (duplicate) {
        throw new ServiceError("conflict", "label: a label with that name already exists on this board");
      }
      values.name = name;
    }
    if (patch.color !== undefined) values.color = patch.color?.trim() || null;
    if (Object.keys(values).length) {
      values.updatedAt = ctx.now().toISOString();
      await ctx.ws.update(L).set(values).where(eq(L.id, id));
    }
    const after = await requireLabel(ctx, id);
    const changes = diff(before, after);
    if (Object.keys(changes).length) {
      emitChange(ctx, { entity: "label", id, boardId: after.boardId, action: "updated" });
      await logActivity(ctx, {
        boardId: after.boardId,
        action: "label.updated",
        details: { changes },
      });
    }
    return after;
  });
}

/** Hard-deletes a label and removes it from every task. */
export async function deleteLabel(ctx: Ctx, id: string): Promise<boolean> {
  return await tx(ctx, async (ctx) => {
    const label = await lockLabel(ctx, id, "exclusive");
    const affected = await ctx.ws
      .select({ taskId: schema.tasks.id, boardId: schema.tasks.boardId })
      .from(schema.taskLabels)
      .innerJoin(schema.tasks, eq(schema.tasks.id, schema.taskLabels.taskId))
      .where(eq(schema.taskLabels.labelId, id))
      .orderBy(asc(schema.tasks.createdAt), sql`${schema.tasks.id} collate "C" asc`);
    await ctx.ws.delete(schema.taskLabels).where(eq(schema.taskLabels.labelId, id));
    emitChange(ctx, { entity: "label", id, boardId: label.boardId, action: "deleted" });
    await logActivity(ctx, {
      boardId: label.boardId,
      action: "label.deleted",
      details: { name: label.name, color: label.color },
    });
    const nowIso = ctx.now().toISOString();
    if (affected.length) {
      const taskIds = affected.map((task) => task.taskId);
      for (const chunk of chunks(taskIds)) {
        if (!chunk.length) continue;
        await ctx.ws.update(schema.tasks).set({ updatedAt: nowIso }).where(inArray(schema.tasks.id, chunk));
      }
      for (const task of affected) {
        emitChange(ctx, { entity: "task", id: task.taskId, boardId: task.boardId, action: "updated" });
      }
      // Logged before the label row is removed so the name snapshot is captured.
      await logActivities(
        ctx,
        affected.map((task) => ({
          taskId: task.taskId,
          boardId: task.boardId,
          action: "task.updated",
          details: { changes: { labels: { from: [label.id], to: [] } } },
        })),
      );
    }
    await ctx.ws.delete(L).where(eq(L.id, id));
    return true;
  });
}

export async function taskLabelIds(ctx: Ctx, taskId: string): Promise<string[]> {
  const rows = await ctx.ws
    .select({ labelId: schema.taskLabels.labelId })
    .from(schema.taskLabels)
    .where(eq(schema.taskLabels.taskId, taskId));
  return rows.map((r) => r.labelId).sort();
}

/** Validates that every label id exists and belongs to `boardId`; returns the deduplicated list. */
export async function validateLabelIds(ctx: Ctx, boardId: string, labelIds: string[]): Promise<string[]> {
  const wanted = [...new Set(labelIds)];
  if (wanted.length) {
    const labels: Label[] = [];
    for (const chunk of chunks(wanted)) {
      if (!chunk.length) continue;
      labels.push(...(await ctx.ws.select(shownColumns(L)).from(L).where(inArray(L.id, chunk))));
    }
    if (labels.length !== wanted.length) {
      const found = new Set(labels.map((l) => l.id));
      const missing = wanted.filter((id) => !found.has(id));
      throw new ServiceError("not_found", `labels: unknown label ${missing.join(", ")}`);
    }
    const foreign = labels.filter((label) => label.boardId !== boardId);
    if (foreign.length) {
      throw new ServiceError(
        "invalid",
        `labels: ${foreign.map((l) => l.name).join(", ")} belong${foreign.length === 1 ? "s" : ""} to another board`,
      );
    }
  }
  return wanted;
}

/** Replaces a task's labels; every label must belong to the task's board. */
export async function setTaskLabels(ctx: Ctx, taskId: string, labelIds: string[]): Promise<Task> {
  return await tx(ctx, async (ctx) => {
    const task = await lockTask(ctx, taskId);
    const wanted = await validateLabelIds(ctx, task.boardId, labelIds);
    const before = await taskLabelIds(ctx, task.id);
    const after = [...wanted].sort();
    if (before.length === after.length && before.every((id, i) => id === after[i])) {
      return await taskDto(ctx, task);
    }
    await ctx.ws.delete(schema.taskLabels).where(eq(schema.taskLabels.taskId, task.id));
    await insertMany(
      ctx,
      schema.taskLabels,
      after.map((labelId) => ({ taskId: task.id, labelId })),
    );
    const nowIso = ctx.now().toISOString();
    await ctx.ws.update(schema.tasks).set({ updatedAt: nowIso }).where(eq(schema.tasks.id, task.id));
    emitChange(ctx, { entity: "task", id: task.id, boardId: task.boardId, action: "updated" });
    await logActivity(ctx, {
      taskId: task.id,
      boardId: task.boardId,
      action: "task.labels_set",
      details: { from: before, to: after },
    });
    const [row] = await ctx.ws.select().from(schema.tasks).where(eq(schema.tasks.id, task.id)).limit(1);
    if (!row) throw new ServiceError("not_found", "Task not found");
    return await taskDto(ctx, row);
  });
}
