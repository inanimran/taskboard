import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { type Ctx, emitChange, tx } from "../ctx";
import { logActivity } from "./activity";
import { requireBoard } from "./boards";
import { diff, type Task, taskDto } from "./shared";
import { requireTaskRow } from "./taskRows";

export type Label = typeof schema.labels.$inferSelect;

const L = schema.labels;

function getLabel(ctx: Ctx, id: string): Label | null {
  return ctx.db.select().from(L).where(eq(L.id, id)).get() ?? null;
}

function requireLabel(ctx: Ctx, id: string): Label {
  const label = getLabel(ctx, id);
  if (!label) throw new ServiceError("not_found", "Label not found");
  return label;
}

function cleanName(name: string | null | undefined): string {
  const text = name?.trim() ?? "";
  if (!text) throw new ServiceError("invalid", "Label name is required");
  if (text.length > 100) throw new ServiceError("invalid", "Label name: at most 100 characters");
  return text;
}

export function listLabels(ctx: Ctx, idOrKey: string): Label[] {
  const board = requireBoard(ctx, idOrKey);
  return ctx.db
    .select()
    .from(L)
    .where(eq(L.boardId, board.id))
    .orderBy(asc(L.position), asc(L.name), asc(L.id))
    .all();
}

export type NewLabelInput = { name: string; color?: string | null };

export function createLabel(ctx: Ctx, idOrKey: string, input: NewLabelInput): Label {
  return tx(ctx, () => {
    const boardId = requireBoard(ctx, idOrKey).id;
    const name = cleanName(input.name);
    const duplicate = ctx.db
      .select({ id: L.id })
      .from(L)
      .where(and(eq(L.boardId, boardId), sql`lower(${L.name}) = ${name.toLowerCase()}`))
      .get();
    if (duplicate) {
      throw new ServiceError("conflict", "label: a label with that name already exists on this board");
    }
    const max = ctx.db
      .select({ position: sql<number>`coalesce(max(${L.position}), 0)` })
      .from(L)
      .where(eq(L.boardId, boardId))
      .get();
    const nowIso = ctx.now().toISOString();
    const id = randomUUID();
    ctx.db
      .insert(L)
      .values({
        id,
        boardId,
        name,
        color: input.color?.trim() || null,
        position: (max?.position ?? 0) + 1000,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
    const label = requireLabel(ctx, id);
    emitChange(ctx, { entity: "label", id, boardId, action: "created" });
    logActivity(ctx, { boardId, action: "label.created", details: { name } });
    return label;
  });
}

export type LabelPatch = { name?: string | null; color?: string | null };

export function updateLabel(ctx: Ctx, id: string, patch: LabelPatch): Label {
  return tx(ctx, () => {
    const before = requireLabel(ctx, id);
    const values: Partial<typeof L.$inferInsert> = {};
    if (patch.name !== undefined) {
      const name = cleanName(patch.name);
      const duplicate = ctx.db
        .select({ id: L.id })
        .from(L)
        .where(
          and(eq(L.boardId, before.boardId), sql`lower(${L.name}) = ${name.toLowerCase()}`, ne(L.id, id)),
        )
        .get();
      if (duplicate) {
        throw new ServiceError("conflict", "label: a label with that name already exists on this board");
      }
      values.name = name;
    }
    if (patch.color !== undefined) values.color = patch.color?.trim() || null;
    if (Object.keys(values).length) {
      values.updatedAt = ctx.now().toISOString();
      ctx.db.update(L).set(values).where(eq(L.id, id)).run();
    }
    const after = requireLabel(ctx, id);
    const changes = diff(before, after);
    if (Object.keys(changes).length) {
      emitChange(ctx, { entity: "label", id, boardId: after.boardId, action: "updated" });
      logActivity(ctx, {
        boardId: after.boardId,
        action: "label.updated",
        details: { changes },
      });
    }
    return after;
  });
}

/** Hard-deletes a label and removes it from every task. */
export function deleteLabel(ctx: Ctx, id: string): boolean {
  return tx(ctx, () => {
    const label = requireLabel(ctx, id);
    const affected = ctx.db
      .select({ taskId: schema.tasks.id, boardId: schema.tasks.boardId })
      .from(schema.taskLabels)
      .innerJoin(schema.tasks, eq(schema.tasks.id, schema.taskLabels.taskId))
      .where(eq(schema.taskLabels.labelId, id))
      .all();
    ctx.db.delete(schema.taskLabels).where(eq(schema.taskLabels.labelId, id)).run();
    emitChange(ctx, { entity: "label", id, boardId: label.boardId, action: "deleted" });
    logActivity(ctx, {
      boardId: label.boardId,
      action: "label.deleted",
      details: { name: label.name, color: label.color },
    });
    const nowIso = ctx.now().toISOString();
    for (const task of affected) {
      ctx.db.update(schema.tasks).set({ updatedAt: nowIso }).where(eq(schema.tasks.id, task.taskId)).run();
      emitChange(ctx, { entity: "task", id: task.taskId, boardId: task.boardId, action: "updated" });
      // Logged before the label row is removed so the name snapshot is captured.
      logActivity(ctx, {
        taskId: task.taskId,
        boardId: task.boardId,
        action: "task.updated",
        details: { changes: { labels: { from: [label.id], to: [] } } },
      });
    }
    ctx.db.delete(L).where(eq(L.id, id)).run();
    return true;
  });
}

export function taskLabelIds(ctx: Ctx, taskId: string): string[] {
  return ctx.db
    .select({ labelId: schema.taskLabels.labelId })
    .from(schema.taskLabels)
    .where(eq(schema.taskLabels.taskId, taskId))
    .all()
    .map((r) => r.labelId)
    .sort();
}

/** Validates that every label id exists and belongs to `boardId`; returns the deduplicated list. */
export function validateLabelIds(ctx: Ctx, boardId: string, labelIds: string[]): string[] {
  const wanted = [...new Set(labelIds)];
  if (wanted.length) {
    const labels = ctx.db.select().from(L).where(inArray(L.id, wanted)).all();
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
export function setTaskLabels(ctx: Ctx, taskId: string, labelIds: string[]): Task {
  return tx(ctx, () => {
    const task = requireTaskRow(ctx, taskId);
    const wanted = validateLabelIds(ctx, task.boardId, labelIds);
    const before = taskLabelIds(ctx, task.id);
    const after = [...wanted].sort();
    if (before.length === after.length && before.every((id, i) => id === after[i])) {
      return taskDto(ctx, task);
    }
    ctx.db.delete(schema.taskLabels).where(eq(schema.taskLabels.taskId, task.id)).run();
    for (const labelId of after) {
      ctx.db.insert(schema.taskLabels).values({ taskId: task.id, labelId }).run();
    }
    const nowIso = ctx.now().toISOString();
    ctx.db.update(schema.tasks).set({ updatedAt: nowIso }).where(eq(schema.tasks.id, task.id)).run();
    emitChange(ctx, { entity: "task", id: task.id, boardId: task.boardId, action: "updated" });
    logActivity(ctx, {
      taskId: task.id,
      boardId: task.boardId,
      action: "task.labels_set",
      details: { from: before, to: after },
    });
    const row = ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, task.id)).get();
    if (!row) throw new ServiceError("not_found", "Task not found");
    return taskDto(ctx, row);
  });
}
