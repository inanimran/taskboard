import { randomUUID } from "node:crypto";
import * as schema from "@taskboard/database/schema";
import { ServiceError } from "@taskboard/platform/errors";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { type Ctx, emitChange } from "../ctx";
import { taskIdentifierOf } from "../identifiers";
import type { NewRow } from "../workspaceDb";
import { logActivity } from "./activity";
import type { TaskRow } from "./shared";
import { getTaskRow, inSubtree, requireTaskRow, resolveTaskId } from "./taskRows";
import { chunks, insertMany } from "./util";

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
export async function dependencyIds(ctx: Ctx, taskId: string): Promise<string[]> {
  const rows = await ctx.ws.select({ id: D.dependsOnId }).from(D).where(eq(D.taskId, taskId));
  return rows.map((row) => row.id).sort();
}

async function identifierOfRow(ctx: Ctx, row: Pick<TaskRow, "boardId" | "number">): Promise<string> {
  const [board] = await ctx.ws
    .select({ key: schema.boards.key })
    .from(schema.boards)
    .where(eq(schema.boards.id, row.boardId))
    .limit(1);
  return taskIdentifierOf(board?.key ?? "TSK", row.number);
}

async function identifiersFor(ctx: Ctx, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const rows = await ctx.ws
    .select({ id: A.id, number: A.number, key: schema.boards.key })
    .from(A)
    .innerJoin(schema.boards, eq(schema.boards.id, A.boardId))
    .where(inArray(A.id, unique));
  return new Map(rows.map((row) => [row.id, taskIdentifierOf(row.key, row.number)]));
}

async function resolveAddIds(ctx: Ctx, refs: string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const ref of refs) {
    const row = await requireTaskRow(ctx, ref);
    if (!ids.includes(row.id)) ids.push(row.id);
  }
  return ids;
}

async function resolveRemoveIds(ctx: Ctx, refs: string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const ref of refs) {
    const id = await resolveTaskId(ctx, ref, { includeTrashed: true });
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Path from `fromId` to `toId` following depends_on edges among live tasks, or null. */
async function findCirclePath(ctx: Ctx, fromId: string, toId: string): Promise<string[] | null> {
  if (fromId === toId) return [fromId];
  const reachedFrom = new Map<string, string | null>([[fromId, null]]);
  let frontier = [fromId];
  const source = alias(A, "source");
  const target = alias(A, "target");
  while (frontier.length) {
    const next: string[] = [];
    for (const chunk of chunks(frontier)) {
      const edges = await ctx.ws
        .select({ taskId: D.taskId, dependsOnId: D.dependsOnId })
        .from(D)
        .innerJoin(source, and(eq(source.id, D.taskId), isNull(source.deletedAt)))
        .innerJoin(target, and(eq(target.id, D.dependsOnId), isNull(target.deletedAt)))
        .where(inArray(D.taskId, chunk))
        .orderBy(sql`${D.taskId} collate "C" asc`, sql`${D.dependsOnId} collate "C" asc`);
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

async function validateNewEdges(ctx: Ctx, task: TaskRow, ids: string[]): Promise<void> {
  for (const id of ids) {
    if (id === task.id) {
      throw new ServiceError("invalid", "dependsOn: a task cannot depend on itself");
    }
    const target = await getTaskRow(ctx, id);
    if (!target) throw new ServiceError("not_found", `dependsOn: task not found: ${id}`);
    const label = await identifierOfRow(ctx, target);
    if (target.boardId !== task.boardId) {
      throw new ServiceError(
        "invalid",
        `dependsOn: ${label} is on another board; both tasks must be on the same board`,
      );
    }
    if ((await inSubtree(ctx, task.id, target.id)) || (await inSubtree(ctx, target.id, task.id))) {
      throw new ServiceError("invalid", `dependsOn: ${label} is an ancestor or subtask of this task`);
    }
    const path = await findCirclePath(ctx, target.id, task.id);
    if (path) {
      const chain = [task.id, ...path];
      const names = await identifiersFor(ctx, chain);
      const labels = chain.map((taskId) => names.get(taskId) ?? taskId);
      throw new ServiceError("invalid", `dependsOn: that would form a circle (${labels.join(" -> ")})`);
    }
  }
}

/** Computes and validates a dependency change without writing anything. */
export async function planDependencyChange(
  ctx: Ctx,
  task: TaskRow,
  input: DependencyInput,
): Promise<DependencyChange> {
  const before = await dependencyIds(ctx, task.id);
  const beforeSet = new Set(before);
  let afterSet = new Set(before);
  let toValidate: string[] = [];

  if (input.dependsOn !== undefined) {
    const ids = await resolveAddIds(ctx, input.dependsOn);
    afterSet = new Set(ids);
    toValidate = ids;
  } else if (input.addDependsOn !== undefined) {
    const added = await resolveAddIds(ctx, input.addDependsOn);
    toValidate = added.filter((id) => !afterSet.has(id));
    for (const id of added) afterSet.add(id);
  }
  if (input.removeDependsOn !== undefined) {
    for (const id of await resolveRemoveIds(ctx, input.removeDependsOn)) afterSet.delete(id);
  }

  if (afterSet.size > MAX_DEPENDENCIES) {
    throw new ServiceError("invalid", `dependsOn: a task can depend on at most ${MAX_DEPENDENCIES} tasks`);
  }
  await validateNewEdges(
    ctx,
    task,
    [...new Set(toValidate)].filter((id) => afterSet.has(id)),
  );

  const after = [...afterSet].sort();
  const added = after.filter((id) => !beforeSet.has(id));
  const removed = before.filter((id) => !after.includes(id));
  return { before, after, added, removed, changed: added.length > 0 || removed.length > 0 };
}

async function emitUpdatedTasks(ctx: Ctx, taskIds: string[], skip?: Set<string>): Promise<void> {
  const ids = [...new Set(taskIds)].filter((id) => !skip?.has(id));
  if (!ids.length) return;
  for (const chunk of chunks(ids)) {
    const rows = await ctx.ws
      .select({ id: A.id, boardId: A.boardId })
      .from(A)
      .where(and(inArray(A.id, chunk), sql`${A.deletedAt} is null`))
      .orderBy(sql`${A.id} collate "C" asc`);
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
export async function writeDependencyChange(
  ctx: Ctx,
  task: TaskRow,
  change: DependencyChange,
  opts: WriteDependencyOptions = {},
): Promise<void> {
  if (!change.changed) return;
  const nowIso = ctx.now().toISOString();
  if (change.removed.length) {
    await ctx.ws.delete(D).where(and(eq(D.taskId, task.id), inArray(D.dependsOnId, change.removed)));
  }
  for (const depId of change.added) {
    await ctx.ws
      .insert(D)
      .values({ taskId: task.id, dependsOnId: depId, createdAt: nowIso })
      .onConflictDoNothing();
  }
  await ctx.ws.update(A).set({ updatedAt: nowIso }).where(eq(A.id, task.id));
  if (opts.log !== false) {
    await logActivity(ctx, {
      taskId: task.id,
      boardId: task.boardId,
      action: opts.action ?? "task.depends_on_set",
      ...(opts.batchId ? { batchId: opts.batchId } : {}),
      details: { from: change.before, to: change.after },
    });
  }
  if (opts.emit !== false) {
    emitChange(ctx, { entity: "task", id: task.id, boardId: task.boardId, action: "updated" });
    await emitUpdatedTasks(ctx, [...change.added, ...change.removed], new Set([task.id]));
  }
}

/** Filters stored ids to those still valid for `task`; reports dropped ids. */
export async function restoreDependencyIds(
  ctx: Ctx,
  task: TaskRow,
  ids: string[],
): Promise<DependencyChange & { dropped: string[] }> {
  const before = await dependencyIds(ctx, task.id);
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
    const [targetRow] = await ctx.ws.select().from(A).where(eq(A.id, id)).limit(1);
    if (!targetRow || targetRow.boardId !== task.boardId) {
      dropped.push(id);
      continue;
    }
    if ((await inSubtree(ctx, task.id, id)) || (await inSubtree(ctx, id, task.id))) {
      dropped.push(id);
      continue;
    }
    if (await findCirclePath(ctx, id, task.id)) {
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
export async function dependencyOwnerIdsTouching(ctx: Ctx, taskIds: string[]): Promise<string[]> {
  const owners = new Set<string>();
  for (const chunk of chunks([...new Set(taskIds)])) {
    const rows = await ctx.ws
      .select({ id: D.taskId })
      .from(D)
      .where(or(inArray(D.taskId, chunk), inArray(D.dependsOnId, chunk)));
    for (const row of rows) owners.add(row.id);
  }
  return [...owners];
}

/** Removes every dependency edge crossing the moved set; edges within it survive. */
export async function removeCrossBoardDependencies(
  ctx: Ctx,
  movedIds: string[],
): Promise<DependencyChange[]> {
  const moved = new Set(movedIds);
  if (!moved.size) return [];
  const edges = new Map<string, { taskId: string; dependsOnId: string }>();
  for (const chunk of chunks([...moved])) {
    const rows = await ctx.ws
      .select({ taskId: D.taskId, dependsOnId: D.dependsOnId })
      .from(D)
      .where(or(inArray(D.taskId, chunk), inArray(D.dependsOnId, chunk)));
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
  for (const ownerId of removedByOwner.keys()) {
    beforeByOwner.set(ownerId, await dependencyIds(ctx, ownerId));
  }
  const nowIso = ctx.now().toISOString();
  for (const [ownerId, depIds] of removedByOwner) {
    await ctx.ws.delete(D).where(and(eq(D.taskId, ownerId), inArray(D.dependsOnId, depIds)));
    await ctx.ws.update(A).set({ updatedAt: nowIso }).where(eq(A.id, ownerId));
  }
  const changes: DependencyChange[] = [];
  for (const [ownerId, depIds] of removedByOwner) {
    const before = beforeByOwner.get(ownerId) ?? [];
    const after = before.filter((id) => !depIds.includes(id));
    const [owner] = await ctx.ws.select().from(A).where(eq(A.id, ownerId)).limit(1);
    if (owner) {
      await logActivity(ctx, {
        taskId: ownerId,
        boardId: owner.boardId,
        action: "task.depends_on_set",
        details: { from: before, to: after, byMove: true },
      });
    }
    changes.push({ before, after, added: [], removed: depIds, changed: true });
  }
  await emitUpdatedTasks(ctx, [...removedByOwner.keys(), ...removed.map((edge) => edge.dependsOnId)]);
  return changes;
}

/** Refreshes live tasks connected to the changed tasks in either dependency direction. */
export async function emitDependencyNeighborUpdates(ctx: Ctx, changedIds: string[]): Promise<void> {
  const unique = [...new Set(changedIds)];
  if (!unique.length) return;
  const changed = new Set(unique);
  const neighbors = new Set<string>();
  for (const chunk of chunks(unique)) {
    const owners = await ctx.ws.select({ id: D.taskId }).from(D).where(inArray(D.dependsOnId, chunk));
    const targets = await ctx.ws.select({ id: D.dependsOnId }).from(D).where(inArray(D.taskId, chunk));
    for (const row of owners) if (!changed.has(row.id)) neighbors.add(row.id);
    for (const row of targets) if (!changed.has(row.id)) neighbors.add(row.id);
  }
  await emitUpdatedTasks(ctx, [...neighbors]);
}

/** Drops dependency edges of restored tasks that would close a circle with the live graph. */
export async function pruneRestoredDependencyCycles(ctx: Ctx, restoredIds: string[]): Promise<void> {
  const restored = [...new Set(restoredIds)];
  if (!restored.length) return;
  const original = new Map<string, string[]>();
  for (const id of restored) original.set(id, []);
  const edges: { taskId: string; dependsOnId: string }[] = [];
  for (const chunk of chunks(restored)) {
    const rows = await ctx.ws
      .select({ taskId: D.taskId, dependsOnId: D.dependsOnId })
      .from(D)
      .where(inArray(D.taskId, chunk))
      .orderBy(sql`${D.taskId} collate "C" asc`, sql`${D.dependsOnId} collate "C" asc`);
    for (const row of rows) {
      original.get(row.taskId)?.push(row.dependsOnId);
      edges.push(row);
    }
  }
  const targetIds = [...new Set(edges.map((edge) => edge.dependsOnId))];
  const liveTargets = new Set<string>();
  for (const chunk of chunks(targetIds)) {
    const rows = await ctx.ws
      .select({ id: A.id, deletedAt: A.deletedAt })
      .from(A)
      .where(inArray(A.id, chunk));
    for (const row of rows) {
      if (!row.deletedAt) liveTargets.add(row.id);
    }
  }
  const outgoing = edges.filter((edge) => liveTargets.has(edge.dependsOnId));
  const removedByOwner = new Map<string, string[]>();
  const nowIso = ctx.now().toISOString();
  for (const edge of outgoing) {
    if (!(await findCirclePath(ctx, edge.dependsOnId, edge.taskId))) continue;
    await ctx.ws.delete(D).where(and(eq(D.taskId, edge.taskId), eq(D.dependsOnId, edge.dependsOnId)));
    const list = removedByOwner.get(edge.taskId);
    if (list) list.push(edge.dependsOnId);
    else removedByOwner.set(edge.taskId, [edge.dependsOnId]);
  }
  if (!removedByOwner.size) return;
  const ownerIds = [...removedByOwner.keys()];
  const owners = new Map<string, typeof A.$inferSelect>();
  for (const chunk of chunks(ownerIds)) {
    const rows = await ctx.ws.select().from(A).where(inArray(A.id, chunk));
    for (const row of rows) owners.set(row.id, row);
  }
  const changedOwners: string[] = [];
  const changedTargets: string[] = [];
  const activityRows: NewRow<typeof schema.taskActivity>[] = [];
  for (const [ownerId, removedIds] of removedByOwner) {
    const owner = owners.get(ownerId);
    if (!owner) continue;
    const before = original.get(ownerId) ?? [];
    const removedSet = new Set(removedIds);
    const after = before.filter((id) => !removedSet.has(id));
    activityRows.push({
      id: randomUUID(),
      taskId: ownerId,
      boardId: owner.boardId,
      action: "task.depends_on_set",
      actor: ctx.actor,
      userId: ctx.userId,
      details: { from: before, to: after, byRestore: true },
      batchId: null,
      at: ctx.now().toISOString(),
    });
    changedOwners.push(ownerId);
    changedTargets.push(...removedIds);
  }
  if (changedOwners.length) {
    await ctx.ws.update(A).set({ updatedAt: nowIso }).where(inArray(A.id, changedOwners));
    await insertMany(ctx, schema.taskActivity, activityRows);
  }
  await emitUpdatedTasks(ctx, [...changedOwners, ...changedTargets], new Set(changedOwners));
}
