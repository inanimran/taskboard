import { taskDependencies, tasks as tasksTable } from "@taskboard/database/schema";
import { describe, expect, it } from "vitest";
import {
  boardCards,
  bulkUpdateTasks,
  completeTask,
  createBoard,
  createTask,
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
  undoBatch,
  updateTask,
} from "../index";
import { createTestCtx } from "../testing";

const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
};

async function expectError(fn: () => Promise<unknown>, code: string): Promise<ServiceError> {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ServiceError);
    expect((error as ServiceError).code).toBe(code);
    return error as ServiceError;
  }
  throw new Error(`expected ServiceError ${code}`);
}

const depsOf = (task: Task | null) => task?.dependsOn ?? [];
const depIds = async (ctx: Awaited<ReturnType<typeof createTestCtx>>, id: string) =>
  depsOf(await getTask(ctx, id))
    .map((dep) => dep.id)
    .sort();

describe("task dependencies", () => {
  it("refuses self, cross-board, ancestor/descendant and direct/indirect circles naming the circle", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const a = await createTask(ctx, { boardId: alpha.id, title: "A" });
    const b = await createTask(ctx, { boardId: alpha.id, title: "B" });
    const c = await createTask(ctx, { boardId: alpha.id, title: "C" });
    const other = await createTask(ctx, { boardId: beta.id, title: "Other" });
    const child = await createTask(ctx, { boardId: alpha.id, title: "Child", parentTaskId: a.id });

    await expectError(async () => await updateTask(ctx, a.id, { addDependsOn: [a.id] }), "invalid");
    await expectError(async () => await updateTask(ctx, a.id, { addDependsOn: [other.id] }), "invalid");
    await expectError(async () => await updateTask(ctx, a.id, { addDependsOn: [child.id] }), "invalid");
    await expectError(async () => await updateTask(ctx, child.id, { addDependsOn: [a.id] }), "invalid");
    await expectError(
      async () => await createTask(ctx, { boardId: alpha.id, title: "Bad", dependsOn: [other.id] }),
      "invalid",
    );

    await updateTask(ctx, a.id, { addDependsOn: [b.id] });
    const direct = await expectError(
      async () => await updateTask(ctx, b.id, { addDependsOn: [a.id] }),
      "invalid",
    );
    expect(direct.message).toContain(a.identifier);
    expect(direct.message).toContain(b.identifier);

    await updateTask(ctx, b.id, { addDependsOn: [c.id] });
    const indirect = await expectError(
      async () => await updateTask(ctx, c.id, { addDependsOn: [a.id] }),
      "invalid",
    );
    expect(indirect.message).toContain(a.identifier);
    expect(indirect.message).toContain(b.identifier);
    expect(indirect.message).toContain(c.identifier);
  });

  it("finds a circle through 20 layers of two tasks", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Graph" });
    const stage = must(board.stages[0]);
    const outside = await createTask(ctx, { boardId: board.id, title: "Outside" });
    // Layer 0 is the top task alone; every task depends on both tasks of the next layer.
    const layers = Array.from({ length: 21 }, (_, depth) =>
      depth === 0 ? ["top"] : [`left-${depth}`, `right-${depth}`],
    );
    await ctx.ws.insert(tasksTable).values(
      layers.flat().map((id, index) => ({
        id,
        boardId: board.id,
        stageId: stage.id,
        number: index + 2,
        title: id,
      })),
    );
    await ctx.ws
      .insert(taskDependencies)
      .values(
        layers.flatMap((layer, depth) =>
          layer.flatMap((taskId) =>
            (layers[depth + 1] ?? []).map((dependsOnId) => ({ taskId, dependsOnId })),
          ),
        ),
      );
    // No circle here, so the search visits everything; following each path would never end.
    expect((await updateTask(ctx, outside.id, { addDependsOn: ["top"] })).dependsOn).toHaveLength(1);

    const top = must(await getTask(ctx, "top"));
    const bottom = must(await getTask(ctx, "left-20"));
    const error = await expectError(
      async () => await updateTask(ctx, bottom.id, { addDependsOn: [top.id] }),
      "invalid",
    );
    expect(error.message).toContain(top.identifier);
    expect(error.message).toContain(bottom.identifier);
  });

  it("counts open dependencies across completion, reopening, trashing and restoring", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Counts" });
    const dep = await createTask(ctx, { boardId: board.id, title: "Dep" });
    const task = await createTask(ctx, { boardId: board.id, title: "Waiting", dependsOn: [dep.id] });

    expect(must(await getTask(ctx, task.id)).openDependencies ?? 0).toBe(1);
    expect(depsOf(await getTask(ctx, task.id))[0]).toMatchObject({
      id: dep.id,
      identifier: dep.identifier,
      status: "open",
    });
    expect((must(await getTask(ctx, dep.id)).requiredBy ?? []).map((item) => item.id)).toEqual([task.id]);

    await completeTask(ctx, dep.id);
    expect(must(await getTask(ctx, task.id)).openDependencies ?? 0).toBe(0);
    expect(depsOf(await getTask(ctx, task.id))[0]?.status).toBe("done");

    await reopenTask(ctx, dep.id);
    expect(must(await getTask(ctx, task.id)).openDependencies ?? 0).toBe(1);

    await deleteTask(ctx, dep.id);
    expect(must(await getTask(ctx, task.id)).openDependencies ?? 0).toBe(0);
    expect(depsOf(await getTask(ctx, task.id))).toEqual([]);

    await restoreTask(ctx, dep.id);
    expect(must(await getTask(ctx, task.id)).openDependencies ?? 0).toBe(1);
    expect(depsOf(await getTask(ctx, task.id))[0]?.id).toBe(dep.id);

    expect((await listTasks(ctx, { boardId: board.id, waiting: true })).tasks.map((t) => t.id)).toEqual([
      task.id,
    ]);
    expect((await listTasks(ctx, { boardId: board.id, waiting: false })).tasks.map((t) => t.id)).toEqual([
      dep.id,
    ]);
    expect(
      (await boardCards(ctx, board.id, { waiting: true })).columns
        .flatMap((column) => column.tasks)
        .map((t) => t.id),
    ).toEqual([task.id]);
  });

  it("adds and removes idempotently, logs activity, and undoes bulk removal of still-valid deps", async () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now });
    const alpha = await createBoard(ctx, { name: "Alpha Undo" });
    const beta = await createBoard(ctx, { name: "Beta Undo" });
    const task = await createTask(ctx, { boardId: alpha.id, title: "Task" });
    const a = await createTask(ctx, { boardId: alpha.id, title: "A" });
    const b = await createTask(ctx, { boardId: alpha.id, title: "B" });
    const c = await createTask(ctx, { boardId: alpha.id, title: "C" });

    await updateTask(ctx, task.id, { addDependsOn: [a.id, b.id, c.id] });
    await updateTask(ctx, task.id, { addDependsOn: [a.id] });
    expect(await depIds(ctx, task.id)).toEqual([a.id, b.id, c.id].sort());
    expect(
      (await listActivity(ctx, { taskId: task.id, limit: 50 })).some(
        (e) => e.action === "task.depends_on_set",
      ),
    ).toBe(true);
    await updateTask(ctx, task.id, { removeDependsOn: [c.id] });
    await updateTask(ctx, task.id, { removeDependsOn: [c.id] });
    expect(await depIds(ctx, task.id)).toEqual([a.id, b.id].sort());
    await updateTask(ctx, task.id, { addDependsOn: [c.id] });

    const batch = await bulkUpdateTasks(ctx, [task.id], { removeDependsOn: [a.id, b.id, c.id] });
    expect(await depIds(ctx, task.id)).toEqual([]);
    await moveTask(ctx, a.id, { boardId: beta.id });
    await deleteTask(ctx, b.id);
    now = new Date("2026-02-15T00:00:00.000Z");
    await purgeTrash(ctx, 30);

    const undone = await undoBatch(ctx, must(batch.batchId));
    expect(undone.status).toBe("partially_undone");
    expect(undone.skipped).toContain("dependsOn");
    expect(await depIds(ctx, task.id)).toEqual([c.id]);
  });

  it("removes cross-board dependencies on move, keeps moved-together ones, and undo restores them", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha Move" });
    const beta = await createBoard(ctx, { name: "Beta Move" });
    const parent = await createTask(ctx, { boardId: alpha.id, title: "Parent" });
    const child1 = await createTask(ctx, { boardId: alpha.id, title: "Child 1", parentTaskId: parent.id });
    const child2 = await createTask(ctx, { boardId: alpha.id, title: "Child 2", parentTaskId: parent.id });
    const old1 = await createTask(ctx, { boardId: alpha.id, title: "Old 1" });
    const old2 = await createTask(ctx, { boardId: alpha.id, title: "Old 2" });
    await updateTask(ctx, parent.id, { dependsOn: [old1.id] });
    await updateTask(ctx, child1.id, { dependsOn: [child2.id, old1.id] });
    await updateTask(ctx, old2.id, { dependsOn: [child1.id] });

    const batch = await bulkUpdateTasks(ctx, [parent.id], { boardId: beta.id });
    expect(must(await getTask(ctx, parent.id)).boardId).toBe(beta.id);
    expect(must(await getTask(ctx, child1.id)).boardId).toBe(beta.id);
    expect(must(await getTask(ctx, child2.id)).boardId).toBe(beta.id);
    expect(await depIds(ctx, parent.id)).toEqual([]);
    expect(await depIds(ctx, child1.id)).toEqual([child2.id]);
    expect(await depIds(ctx, old2.id)).toEqual([]);
    expect(must(await getTask(ctx, old1.id)).requiredBy ?? []).toEqual([]);

    const undone = await undoBatch(ctx, must(batch.batchId));
    expect(undone.status).toBe("undone");
    expect(must(await getTask(ctx, parent.id)).boardId).toBe(alpha.id);
    expect(await depIds(ctx, parent.id)).toEqual([old1.id]);
    expect(await depIds(ctx, child1.id)).toEqual([child2.id, old1.id].sort());
    expect(await depIds(ctx, old2.id)).toEqual([child1.id]);
  });

  it("drops a restored task's dependency that would now close a circle and starts recurrence copies clean", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Restore circle" });
    const a = await createTask(ctx, { boardId: board.id, title: "A" });
    const b = await createTask(ctx, { boardId: board.id, title: "B" });
    const c = await createTask(ctx, { boardId: board.id, title: "C" });
    await updateTask(ctx, a.id, { dependsOn: [b.id] });
    await updateTask(ctx, b.id, { dependsOn: [c.id] });
    await deleteTask(ctx, b.id);
    await updateTask(ctx, c.id, { addDependsOn: [a.id] });
    await restoreTask(ctx, b.id);

    expect(await depIds(ctx, a.id)).toEqual([b.id]);
    expect(await depIds(ctx, b.id)).toEqual([]);
    expect(await depIds(ctx, c.id)).toEqual([a.id]);

    const recurring = await createTask(ctx, {
      boardId: board.id,
      title: "Daily",
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    await updateTask(ctx, recurring.id, { addDependsOn: [a.id] });
    const spawned = must((await completeTask(ctx, recurring.id)).spawned);
    expect(depsOf(spawned)).toEqual([]);
    expect(spawned.openDependencies ?? 0).toBe(0);
  });
});
