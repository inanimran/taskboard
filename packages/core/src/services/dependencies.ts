import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { type Ctx, emitChange } from "../ctx";
import { taskIdentifierOf } from "../identifiers";
import { logActivity } from "./activity";
import type { TaskRow } from "./shared";
import { getTaskRow, inSubtree, requireTaskRow, resolveTaskId } from "./taskRows";
import { chunks } from "./util";

const D = schema.taskDependencies;
const A = schema.tasks;

export const MAX_DEPENDENCIES = 20;

export type DependencyInput = {
  dependsOn?: string[];
  addDependsOn?: string[];
  removeDependsOn?: string[];
};

export type DependencyChange = {
  before: string[];
  after: string[];
  added: string[];
  removed: string[];
  changed: boolean;
};

/** Stored dependency target ids of one task (including trashed targets), sorted. */
export function dependencyIds(ctx: Ctx, taskId: string): string[] {
  return ctx.db
    .select({ id: D.dependsOnId })
    .from(D)
    .where(eq(D.taskId, taskId))
    .all()
    .map((row) => row.id)
    .sort();
}

function identifierOfRow(ctx: Ctx, row: Pick<TaskRow, "boardId" | "number">): string {
  const board = ctx.db
    .select({ key: schema.boards.key })
    .from(schema.boards)
    .where(eq(schema.boards.id, row.boardId))
    .get();
  return taskIdentifierOf(board?.key ?? "TSK", row.number);
}

function identifiersFor(ctx: Ctx, ids: string[]): Map<string, string> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const rows = ctx.db
    .select({ id: A.id, number: A.number, key: schema.boards.key })
    .from(A)
    .innerJoin(schema.boards, eq(schema.boards.id, A.boardId))
    .where(inArray(A.id, unique))
    .all();
  return new Map(rows.map((row) => [row.id, taskIdentifierOf(row.key, row.number)]));
}

function resolveAddIds(ctx: Ctx, refs: string[]): string[] {
  const ids: string[] = [];
  for (const ref of refs) {
    const row = requireTaskRow(ctx, ref);
    if (!ids.includes(row.id)) ids.push(row.id);
  }
  return ids;
}

function resolveRemoveIds(ctx: Ctx, refs: string[]): string[] {
  const ids: string[] = [];
  for (const ref of refs) {
    const id = resolveTaskId(ctx, ref, { includeTrashed: true });
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Path from `fromId` to `toId` following depends_on edges among live tasks, or null. */
function findCirclePath(ctx: Ctx, fromId: string, toId: string): string[] | null {
  if (fromId === toId) return [fromId];
  const reachedFrom = new Map<string, string | null>([[fromId, null]]);
  let frontier = [fromId];
  const source = alias(A, "source");
  const target = alias(A, "target");
  while (frontier.length) {
    const next: string[] = [];
    for (const chunk of chunks(frontier)) {
      const edges = ctx.db
        .select({ taskId: D.taskId, dependsOnId: D.dependsOnId })
        .from(D)
        .innerJoin(source, and(eq(source.id, D.taskId), isNull(source.deletedAt)))
        .innerJoin(target, and(eq(target.id, D.dependsOnId), isNull(target.deletedAt)))
        .where(inArray(D.taskId, chunk))
        .orderBy(asc(D.taskId), asc(D.dependsOnId))
        .all();
      for (const edge of edges) {
        if (reachedFrom.has(edge.dependsOnId)) continue;
        reachedFrom.set(edge.dependsOnId, edge.taskId);
        if (edge.dependsOnId === toId) {
          const path: string[] = [];
          let current: string | null = toId;
          while (current !== null) {
            path.push(current);
            current = reachedFrom.get(current) ?? null;
          }
          return path.reverse();
        }
        next.push(edge.dependsOnId);
      }
    }
    frontier = next;
  }
  return null;
}

function validateNewEdges(ctx: Ctx, task: TaskRow, ids: string[]): void {
  for (const id of ids) {
    if (id === task.id) {
      throw new ServiceError("invalid", "dependsOn: a task cannot depend on itself");
    }
    const target = getTaskRow(ctx, id);
    if (!target) throw new ServiceError("not_found", `dependsOn: task not found: ${id}`);
    const label = identifierOfRow(ctx, target);
    if (target.boardId !== task.boardId) {
      throw new ServiceError(
        "invalid",
        `dependsOn: ${label} is on another board; both tasks must be on the same board`,
      );
    }
    if (inSubtree(ctx, task.id, target.id) || inSubtree(ctx, target.id, task.id)) {
      throw new ServiceError("invalid", `dependsOn: ${label} is an ancestor or subtask of this task`);
    }
    const path = findCirclePath(ctx, target.id, task.id);
    if (path) {
      const chain = [task.id, ...path];
      const names = identifiersFor(ctx, chain);
      const labels = chain.map((taskId) => names.get(taskId) ?? taskId);
      throw new ServiceError("invalid", `dependsOn: that would form a circle (${labels.join(" -> ")})`);
    }
  }
}

/** Computes and validates a dependency change without writing anything. */
export function planDependencyChange(ctx: Ctx, task: TaskRow, input: DependencyInput): DependencyChange {
  const before = dependencyIds(ctx, task.id);
  const beforeSet = new Set(before);
  let afterSet = new Set(before);
  let toValidate: string[] = [];

  if (input.dependsOn !== undefined) {
    const ids = resolveAddIds(ctx, input.dependsOn);
    afterSet = new Set(ids);
    toValidate = ids;
  } else if (input.addDependsOn !== undefined) {
    const added = resolveAddIds(ctx, input.addDependsOn);
    toValidate = added.filter((id) => !afterSet.has(id));
    for (const id of added) afterSet.add(id);
  }
  if (input.removeDependsOn !== undefined) {
    for (const id of resolveRemoveIds(ctx, input.removeDependsOn)) afterSet.delete(id);
  }

  if (afterSet.size > MAX_DEPENDENCIES) {
    throw new ServiceError("invalid", `dependsOn: a task can depend on at most ${MAX_DEPENDENCIES} tasks`);
  }
  validateNewEdges(
    ctx,
    task,
    [...new Set(toValidate)].filter((id) => afterSet.has(id)),
  );

  const after = [...afterSet].sort();
  const added = after.filter((id) => !beforeSet.has(id));
  const removed = before.filter((id) => !after.includes(id));
  return { before, after, added, removed, changed: added.length > 0 || removed.length > 0 };
}

function emitUpdatedTasks(ctx: Ctx, taskIds: string[], skip?: Set<string>): void {
  const ids = [...new Set(taskIds)].filter((id) => !skip?.has(id));
  if (!ids.length) return;
  for (const chunk of chunks(ids)) {
    const rows = ctx.db
      .select({ id: A.id, boardId: A.boardId })
      .from(A)
      .where(and(inArray(A.id, chunk), sql`${A.deletedAt} is null`))
      .all();
    for (const row of rows) {
      emitChange(ctx, { entity: "task", id: row.id, boardId: row.boardId, action: "updated" });
    }
  }
}

export type WriteDependencyOptions = {
  log?: boolean;
  emit?: boolean;
  batchId?: string | null;
  action?: string;
};

/** Applies a computed dependency change and records it in the activity log. */
export function writeDependencyChange(
  ctx: Ctx,
  task: TaskRow,
  change: DependencyChange,
  opts: WriteDependencyOptions = {},
): void {
  if (!change.changed) return;
  const nowIso = ctx.now().toISOString();
  if (change.removed.length) {
    ctx.db
      .delete(D)
      .where(and(eq(D.taskId, task.id), inArray(D.dependsOnId, change.removed)))
      .run();
  }
  for (const depId of change.added) {
    ctx.db
      .insert(D)
      .values({ taskId: task.id, dependsOnId: depId, createdAt: nowIso })
      .onConflictDoNothing()
      .run();
  }
  ctx.db.update(A).set({ updatedAt: nowIso }).where(eq(A.id, task.id)).run();
  if (opts.log !== false) {
    logActivity(ctx, {
      taskId: task.id,
      boardId: task.boardId,
      action: opts.action ?? "task.depends_on_set",
      ...(opts.batchId ? { batchId: opts.batchId } : {}),
      details: { from: change.before, to: change.after },
    });
  }
  if (opts.emit !== false) {
    emitChange(ctx, { entity: "task", id: task.id, boardId: task.boardId, action: "updated" });
    emitUpdatedTasks(ctx, [...change.added, ...change.removed], new Set([task.id]));
  }
}

/** Filters stored ids to those still valid for `task`; reports dropped ids. */
export function restoreDependencyIds(
  ctx: Ctx,
  task: TaskRow,
  ids: string[],
): DependencyChange & { dropped: string[] } {
  const before = dependencyIds(ctx, task.id);
  const target: string[] = [];
  const dropped: string[] = [];
  for (const id of [...new Set(ids)]) {
    if (target.length >= MAX_DEPENDENCIES) {
      dropped.push(id);
      continue;
    }
    if (id === task.id) {
      dropped.push(id);
      continue;
    }
    const targetRow = ctx.db.select().from(A).where(eq(A.id, id)).get();
    if (!targetRow || targetRow.boardId !== task.boardId) {
      dropped.push(id);
      continue;
    }
    if (inSubtree(ctx, task.id, id) || inSubtree(ctx, id, task.id)) {
      dropped.push(id);
      continue;
    }
    if (findCirclePath(ctx, id, task.id)) {
      dropped.push(id);
      continue;
    }
    target.push(id);
  }
  target.sort();
  const beforeSet = new Set(before);
  const targetSet = new Set(target);
  const added = target.filter((id) => !beforeSet.has(id));
  const removed = before.filter((id) => !targetSet.has(id));
  return {
    before,
    after: target,
    added,
    removed,
    changed: added.length > 0 || removed.length > 0,
    dropped,
  };
}

/** Owners (task_id) of every dependency edge touching any of `taskIds` in either direction. */
export function dependencyOwnerIdsTouching(ctx: Ctx, taskIds: string[]): string[] {
  const owners = new Set<string>();
  for (const chunk of chunks([...new Set(taskIds)])) {
    const rows = ctx.db
      .select({ id: D.taskId })
      .from(D)
      .where(or(inArray(D.taskId, chunk), inArray(D.dependsOnId, chunk)))
      .all();
    for (const row of rows) owners.add(row.id);
  }
  return [...owners];
}

/** Removes every dependency edge crossing the moved set; edges within it survive. */
export function removeCrossBoardDependencies(ctx: Ctx, movedIds: string[]): DependencyChange[] {
  const moved = new Set(movedIds);
  if (!moved.size) return [];
  const edges = new Map<string, { taskId: string; dependsOnId: string }>();
  for (const chunk of chunks([...moved])) {
    const rows = ctx.db
      .select({ taskId: D.taskId, dependsOnId: D.dependsOnId })
      .from(D)
      .where(or(inArray(D.taskId, chunk), inArray(D.dependsOnId, chunk)))
      .all();
    for (const row of rows) edges.set(`${row.taskId}>${row.dependsOnId}`, row);
  }
  const removed = [...edges.values()].filter(
    (edge) => moved.has(edge.taskId) !== moved.has(edge.dependsOnId),
  );
  if (!removed.length) return [];
  const removedByOwner = new Map<string, string[]>();
  for (const edge of removed) {
    const list = removedByOwner.get(edge.taskId);
    if (list) list.push(edge.dependsOnId);
    else removedByOwner.set(edge.taskId, [edge.dependsOnId]);
  }
  const beforeByOwner = new Map<string, string[]>();
  for (const ownerId of removedByOwner.keys()) beforeByOwner.set(ownerId, dependencyIds(ctx, ownerId));
  const nowIso = ctx.now().toISOString();
  for (const [ownerId, depIds] of removedByOwner) {
    ctx.db
      .delete(D)
      .where(and(eq(D.taskId, ownerId), inArray(D.dependsOnId, depIds)))
      .run();
    ctx.db.update(A).set({ updatedAt: nowIso }).where(eq(A.id, ownerId)).run();
  }
  const changes: DependencyChange[] = [];
  for (const [ownerId, depIds] of removedByOwner) {
    const before = beforeByOwner.get(ownerId) ?? [];
    const after = before.filter((id) => !depIds.includes(id));
    const owner = ctx.db.select().from(A).where(eq(A.id, ownerId)).get();
    if (owner) {
      logActivity(ctx, {
        taskId: ownerId,
        boardId: owner.boardId,
        action: "task.depends_on_set",
        details: { from: before, to: after, byMove: true },
      });
    }
    changes.push({ before, after, added: [], removed: depIds, changed: true });
  }
  emitUpdatedTasks(ctx, [...removedByOwner.keys(), ...removed.map((edge) => edge.dependsOnId)]);
  return changes;
}

/** Refreshes live tasks connected to the changed tasks in either dependency direction. */
export function emitDependencyNeighborUpdates(ctx: Ctx, changedIds: string[]): void {
  const unique = [...new Set(changedIds)];
  if (!unique.length) return;
  const changed = new Set(unique);
  const neighbors = new Set<string>();
  for (const chunk of chunks(unique)) {
    const owners = ctx.db.select({ id: D.taskId }).from(D).where(inArray(D.dependsOnId, chunk)).all();
    const targets = ctx.db.select({ id: D.dependsOnId }).from(D).where(inArray(D.taskId, chunk)).all();
    for (const row of owners) if (!changed.has(row.id)) neighbors.add(row.id);
    for (const row of targets) if (!changed.has(row.id)) neighbors.add(row.id);
  }
  emitUpdatedTasks(ctx, [...neighbors]);
}

/** Drops dependency edges of restored tasks that would close a circle with the live graph. */
export function pruneRestoredDependencyCycles(ctx: Ctx, restoredIds: string[]): void {
  const restored = new Set(restoredIds);
  if (!restored.size) return;
  const outgoing: { taskId: string; dependsOnId: string }[] = [];
  for (const chunk of chunks([...restored])) {
    const rows = ctx.db
      .select({ taskId: D.taskId, dependsOnId: D.dependsOnId })
      .from(D)
      .where(inArray(D.taskId, chunk))
      .orderBy(asc(D.taskId), asc(D.dependsOnId))
      .all();
    for (const row of rows) {
      const target = ctx.db
        .select({ id: A.id, deletedAt: A.deletedAt })
        .from(A)
        .where(eq(A.id, row.dependsOnId))
        .get();
      if (!target || target.deletedAt) continue;
      if (!outgoing.some((edge) => edge.taskId === row.taskId && edge.dependsOnId === row.dependsOnId)) {
        outgoing.push(row);
      }
    }
  }
  const original = new Map<string, string[]>();
  for (const id of restored) original.set(id, dependencyIds(ctx, id));
  const removedByOwner = new Map<string, string[]>();
  const nowIso = ctx.now().toISOString();
  for (const edge of outgoing) {
    if (!findCirclePath(ctx, edge.dependsOnId, edge.taskId)) continue;
    ctx.db
      .delete(D)
      .where(and(eq(D.taskId, edge.taskId), eq(D.dependsOnId, edge.dependsOnId)))
      .run();
    const list = removedByOwner.get(edge.taskId);
    if (list) list.push(edge.dependsOnId);
    else removedByOwner.set(edge.taskId, [edge.dependsOnId]);
  }
  if (!removedByOwner.size) return;
  const changedOwners: string[] = [];
  const changedTargets: string[] = [];
  for (const [ownerId, removedIds] of removedByOwner) {
    const owner = ctx.db.select().from(A).where(eq(A.id, ownerId)).get();
    if (!owner) continue;
    const before = original.get(ownerId) ?? [];
    const after = dependencyIds(ctx, ownerId);
    ctx.db.update(A).set({ updatedAt: nowIso }).where(eq(A.id, ownerId)).run();
    logActivity(ctx, {
      taskId: ownerId,
      boardId: owner.boardId,
      action: "task.depends_on_set",
      details: { from: before, to: after, byRestore: true },
    });
    changedOwners.push(ownerId);
    changedTargets.push(...removedIds);
  }
  emitUpdatedTasks(ctx, [...changedOwners, ...changedTargets], new Set(changedOwners));
}
