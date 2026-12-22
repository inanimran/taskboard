import { describe, expect, it } from "vitest";
import {
  boardCards,
  bulkUpdateTasks,
  completeTask,
  createBoard,
  createTask,
  createTestCtx,
  deleteTask,
  getTask,
  listActivity,
  listTasks,
  moveTask,
  purgeTrash,
  reopenTask,
  restoreTask,
  ServiceError,
  type Task,
  taskDependencies,
  tasks as tasksTable,
  undoBatch,
  updateTask,
} from "../index";

const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
};

function expectError(fn: () => unknown, code: string): ServiceError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ServiceError);
    expect((error as ServiceError).code).toBe(code);
    return error as ServiceError;
  }
  throw new Error(`expected ServiceError ${code}`);
}

const depsOf = (task: Task | null) => task?.dependsOn ?? [];
const depIds = (ctx: ReturnType<typeof createTestCtx>, id: string) =>
  depsOf(getTask(ctx, id))
    .map((dep) => dep.id)
    .sort();

describe("task dependencies", () => {
  it("refuses self, cross-board, ancestor/descendant and direct/indirect circles naming the circle", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    const a = createTask(ctx, { boardId: alpha.id, title: "A" });
    const b = createTask(ctx, { boardId: alpha.id, title: "B" });
    const c = createTask(ctx, { boardId: alpha.id, title: "C" });
    const other = createTask(ctx, { boardId: beta.id, title: "Other" });
    const child = createTask(ctx, { boardId: alpha.id, title: "Child", parentTaskId: a.id });

    expectError(() => updateTask(ctx, a.id, { addDependsOn: [a.id] }), "invalid");
    expectError(() => updateTask(ctx, a.id, { addDependsOn: [other.id] }), "invalid");
    expectError(() => updateTask(ctx, a.id, { addDependsOn: [child.id] }), "invalid");
    expectError(() => updateTask(ctx, child.id, { addDependsOn: [a.id] }), "invalid");
    expectError(() => createTask(ctx, { boardId: alpha.id, title: "Bad", dependsOn: [other.id] }), "invalid");

    updateTask(ctx, a.id, { addDependsOn: [b.id] });
    const direct = expectError(() => updateTask(ctx, b.id, { addDependsOn: [a.id] }), "invalid");
    expect(direct.message).toContain(a.identifier);
    expect(direct.message).toContain(b.identifier);

    updateTask(ctx, b.id, { addDependsOn: [c.id] });
    const indirect = expectError(() => updateTask(ctx, c.id, { addDependsOn: [a.id] }), "invalid");
    expect(indirect.message).toContain(a.identifier);
    expect(indirect.message).toContain(b.identifier);
    expect(indirect.message).toContain(c.identifier);
  });

  it("finds a circle quickly through 20 layers of two tasks", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Graph" });
    const top = createTask(ctx, { boardId: board.id, title: "Top" });
    let layer = [top];
    for (let depth = 0; depth < 20; depth++) {
      const left = createTask(ctx, { boardId: board.id, title: `Left ${depth}` });
      const right = createTask(ctx, { boardId: board.id, title: `Right ${depth}` });
      for (const task of layer) updateTask(ctx, task.id, { addDependsOn: [left.id, right.id] });
      layer = [left, right];
    }
    const bottom = must(layer[0]);
    const started = performance.now();
    const error = expectError(() => updateTask(ctx, bottom.id, { addDependsOn: [top.id] }), "invalid");
    expect(performance.now() - started).toBeLessThan(1500);
    expect(error.message).toContain(top.identifier);
    expect(error.message).toContain(bottom.identifier);
  });

  it("finds a circle quickly through a chain of 1,000 tasks", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Chain" });
    const stage = must(board.stages[0]);
    const ids = Array.from({ length: 1000 }, (_, index) => `chain-${index}`);
    for (let start = 0; start < ids.length; start += 100) {
      ctx.db
        .insert(tasksTable)
        .values(
          ids.slice(start, start + 100).map((id, offset) => ({
            id,
            boardId: board.id,
            stageId: stage.id,
            number: start + offset + 1,
            title: `Task ${start + offset}`,
          })),
        )
        .run();
    }
    for (let start = 0; start < ids.length - 1; start += 100) {
      ctx.db
        .insert(taskDependencies)
        .values(
          ids.slice(start, start + 100).flatMap((taskId, offset) => {
            const next = ids[start + offset + 1];
            return next ? [{ taskId, dependsOnId: next }] : [];
          }),
        )
        .run();
    }
    const top = must(getTask(ctx, must(ids[0])));
    const bottom = must(getTask(ctx, must(ids[999])));
    const started = performance.now();
    const error = expectError(() => updateTask(ctx, bottom.id, { addDependsOn: [top.id] }), "invalid");
    expect(performance.now() - started).toBeLessThan(1500);
    expect(error.message).toContain(top.identifier);
    expect(error.message).toContain(bottom.identifier);
  });

  it("counts open dependencies across completion, reopening, trashing and restoring", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Counts" });
    const dep = createTask(ctx, { boardId: board.id, title: "Dep" });
    const task = createTask(ctx, { boardId: board.id, title: "Waiting", dependsOn: [dep.id] });

    expect(must(getTask(ctx, task.id)).openDependencies ?? 0).toBe(1);
    expect(depsOf(getTask(ctx, task.id))[0]).toMatchObject({
      id: dep.id,
      identifier: dep.identifier,
      status: "open",
    });
    expect((must(getTask(ctx, dep.id)).requiredBy ?? []).map((item) => item.id)).toEqual([task.id]);

    completeTask(ctx, dep.id);
    expect(must(getTask(ctx, task.id)).openDependencies ?? 0).toBe(0);
    expect(depsOf(getTask(ctx, task.id))[0]?.status).toBe("done");

    reopenTask(ctx, dep.id);
    expect(must(getTask(ctx, task.id)).openDependencies ?? 0).toBe(1);

    deleteTask(ctx, dep.id);
    expect(must(getTask(ctx, task.id)).openDependencies ?? 0).toBe(0);
    expect(depsOf(getTask(ctx, task.id))).toEqual([]);

    restoreTask(ctx, dep.id);
    expect(must(getTask(ctx, task.id)).openDependencies ?? 0).toBe(1);
    expect(depsOf(getTask(ctx, task.id))[0]?.id).toBe(dep.id);

    expect(listTasks(ctx, { boardId: board.id, waiting: true }).tasks.map((t) => t.id)).toEqual([task.id]);
    expect(listTasks(ctx, { boardId: board.id, waiting: false }).tasks.map((t) => t.id)).toEqual([dep.id]);
    expect(
      boardCards(ctx, board.id, { waiting: true })
        .columns.flatMap((column) => column.tasks)
        .map((t) => t.id),
    ).toEqual([task.id]);
  });

  it("adds and removes idempotently, logs activity, and undoes bulk removal of still-valid deps", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const ctx = createTestCtx({ now: () => now });
    const alpha = createBoard(ctx, { name: "Alpha Undo" });
    const beta = createBoard(ctx, { name: "Beta Undo" });
    const task = createTask(ctx, { boardId: alpha.id, title: "Task" });
    const a = createTask(ctx, { boardId: alpha.id, title: "A" });
    const b = createTask(ctx, { boardId: alpha.id, title: "B" });
    const c = createTask(ctx, { boardId: alpha.id, title: "C" });

    updateTask(ctx, task.id, { addDependsOn: [a.id, b.id, c.id] });
    updateTask(ctx, task.id, { addDependsOn: [a.id] });
    expect(depIds(ctx, task.id)).toEqual([a.id, b.id, c.id].sort());
    expect(
      listActivity(ctx, { taskId: task.id, limit: 50 }).some((e) => e.action === "task.depends_on_set"),
    ).toBe(true);
    updateTask(ctx, task.id, { removeDependsOn: [c.id] });
    updateTask(ctx, task.id, { removeDependsOn: [c.id] });
    expect(depIds(ctx, task.id)).toEqual([a.id, b.id].sort());
    updateTask(ctx, task.id, { addDependsOn: [c.id] });

    const batch = bulkUpdateTasks(ctx, [task.id], { removeDependsOn: [a.id, b.id, c.id] });
    expect(depIds(ctx, task.id)).toEqual([]);
    moveTask(ctx, a.id, { boardId: beta.id });
    deleteTask(ctx, b.id);
    now = new Date("2026-02-15T00:00:00.000Z");
    purgeTrash(ctx, 30);

    const undone = undoBatch(ctx, must(batch.batchId));
    expect(undone.status).toBe("partially_undone");
    expect(undone.skipped).toContain("dependsOn");
    expect(depIds(ctx, task.id)).toEqual([c.id]);
  });

  it("removes cross-board dependencies on move, keeps moved-together ones, and undo restores them", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha Move" });
    const beta = createBoard(ctx, { name: "Beta Move" });
    const parent = createTask(ctx, { boardId: alpha.id, title: "Parent" });
    const child1 = createTask(ctx, { boardId: alpha.id, title: "Child 1", parentTaskId: parent.id });
    const child2 = createTask(ctx, { boardId: alpha.id, title: "Child 2", parentTaskId: parent.id });
    const old1 = createTask(ctx, { boardId: alpha.id, title: "Old 1" });
    const old2 = createTask(ctx, { boardId: alpha.id, title: "Old 2" });
    updateTask(ctx, parent.id, { dependsOn: [old1.id] });
    updateTask(ctx, child1.id, { dependsOn: [child2.id, old1.id] });
    updateTask(ctx, old2.id, { dependsOn: [child1.id] });

    const batch = bulkUpdateTasks(ctx, [parent.id], { boardId: beta.id });
    expect(must(getTask(ctx, parent.id)).boardId).toBe(beta.id);
    expect(must(getTask(ctx, child1.id)).boardId).toBe(beta.id);
    expect(must(getTask(ctx, child2.id)).boardId).toBe(beta.id);
    expect(depIds(ctx, parent.id)).toEqual([]);
    expect(depIds(ctx, child1.id)).toEqual([child2.id]);
    expect(depIds(ctx, old2.id)).toEqual([]);
    expect(must(getTask(ctx, old1.id)).requiredBy ?? []).toEqual([]);

    const undone = undoBatch(ctx, must(batch.batchId));
    expect(undone.status).toBe("undone");
    expect(must(getTask(ctx, parent.id)).boardId).toBe(alpha.id);
    expect(depIds(ctx, parent.id)).toEqual([old1.id]);
    expect(depIds(ctx, child1.id)).toEqual([child2.id, old1.id].sort());
    expect(depIds(ctx, old2.id)).toEqual([child1.id]);
  });

  it("drops a restored task's dependency that would now close a circle and starts recurrence copies clean", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Restore circle" });
    const a = createTask(ctx, { boardId: board.id, title: "A" });
    const b = createTask(ctx, { boardId: board.id, title: "B" });
    const c = createTask(ctx, { boardId: board.id, title: "C" });
    updateTask(ctx, a.id, { dependsOn: [b.id] });
    updateTask(ctx, b.id, { dependsOn: [c.id] });
    deleteTask(ctx, b.id);
    updateTask(ctx, c.id, { addDependsOn: [a.id] });
    restoreTask(ctx, b.id);

    expect(depIds(ctx, a.id)).toEqual([b.id]);
    expect(depIds(ctx, b.id)).toEqual([]);
    expect(depIds(ctx, c.id)).toEqual([a.id]);

    const recurring = createTask(ctx, {
      boardId: board.id,
      title: "Daily",
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    updateTask(ctx, recurring.id, { addDependsOn: [a.id] });
    const spawned = must(completeTask(ctx, recurring.id).spawned);
    expect(depsOf(spawned)).toEqual([]);
    expect(spawned.openDependencies ?? 0).toBe(0);
  });
});
