import { describe, expect, it } from "vitest";
import {
  type BulkPatch,
  bulkUpdateTasks,
  completeTask,
  createBoard,
  createComment,
  createLabel,
  createProperty,
  createTask,
  createTestCtx,
  deleteBoard,
  deleteProperty,
  deleteStage,
  getTask,
  listActivity,
  listStages,
  listTasks,
  listTrash,
  purgeTrash,
  restoreBoard,
  ServiceError,
  setTaskLabels,
  tasks as tasksTable,
  undoBatch,
  updateProperty,
  updateTask,
} from "../index";

const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
};

function expectError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ServiceError);
    expect((error as ServiceError).code).toBe(code);
    return;
  }
  throw new Error(`expected ServiceError ${code}`);
}

describe("bulk updates and undo", () => {
  it("supports dry runs, records inverse ops, undoes fields and labels, and refuses a second undo", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Bulk" });
    const [backlog, doing] = board.stages;
    const label = createLabel(ctx, board.id, { name: "Now" });
    const one = createTask(ctx, { boardId: board.id, title: "One" });
    const two = createTask(ctx, { boardId: board.id, title: "Two" });

    const dry = bulkUpdateTasks(
      ctx,
      [one.id, two.id],
      { stageId: must(doing).id, priority: "high", addLabelIds: [label.id] },
      { dryRun: true },
    );
    expect(dry).toEqual({ batchId: null, dryRun: true, tasks: 2, subtasks: 0 });
    expect(getTask(ctx, one.id)?.priority).toBe("none");

    const result = bulkUpdateTasks(ctx, [one.id, two.id], {
      stageId: must(doing).id,
      priority: "high",
      addLabelIds: [label.id],
    });
    expect(result.batchId).toBeTruthy();
    expect(result.tasks).toBe(2);
    for (const id of [one.id, two.id]) {
      const task = must(getTask(ctx, id));
      expect(task.stageId).toBe(must(doing).id);
      expect(task.priority).toBe("high");
      expect(task.labels.map((l) => l.name)).toEqual(["Now"]);
    }

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone).toEqual({ undone: true, tasks: 2, skipped: [], status: "undone" });
    for (const id of [one.id, two.id]) {
      const task = must(getTask(ctx, id));
      expect(task.stageId).toBe(must(backlog).id);
      expect(task.priority).toBe("none");
      expect(task.labels).toEqual([]);
    }
    expect(undoBatch(ctx, must(result.batchId))).toEqual({
      undone: false,
      tasks: 0,
      skipped: [],
      status: "already_undone",
    });
  });

  it("bulk moves a task across boards, records dropped labels, and restores labels on undo", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha" });
    const beta = createBoard(ctx, { name: "Beta" });
    const oldLabel = createLabel(ctx, alpha.id, { name: "Old" });
    const newLabel = createLabel(ctx, beta.id, { name: "New" });
    const parent = createTask(ctx, { boardId: alpha.id, title: "Parent" });
    const child = createTask(ctx, { boardId: alpha.id, title: "Child", parentTaskId: parent.id });
    setTaskLabels(ctx, parent.id, [oldLabel.id]);
    setTaskLabels(ctx, child.id, [oldLabel.id]);

    const result = bulkUpdateTasks(ctx, [parent.id], {
      boardId: beta.id,
      addLabelIds: [newLabel.id],
    });
    expect(getTask(ctx, parent.id)).toMatchObject({ boardId: beta.id });
    expect(must(getTask(ctx, parent.id)).labels.map((l) => l.id)).toEqual([newLabel.id]);
    expect(getTask(ctx, child.id)?.boardId).toBe(beta.id);
    expect(getTask(ctx, child.id)?.labels).toEqual([]);
    const movedActivity = listActivity(ctx, { taskId: parent.id, limit: 50 }).find(
      (entry) => entry.action === "task.moved",
    );
    expect(movedActivity?.details).toMatchObject({ droppedLabelIds: [oldLabel.id] });

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone.status).toBe("undone");
    expect(getTask(ctx, parent.id)?.boardId).toBe(alpha.id);
    expect(must(getTask(ctx, parent.id)).labels.map((l) => l.id)).toEqual([oldLabel.id]);
    expect(getTask(ctx, child.id)?.boardId).toBe(alpha.id);
    expect(must(getTask(ctx, child.id)).labels.map((l) => l.id)).toEqual([oldLabel.id]);
  });

  it("restores card positions when a bulk stage move is undone", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Positions" });
    const [backlog, doing] = board.stages;
    createTask(ctx, { boardId: board.id, title: "Already doing", stageId: must(doing).id });
    const one = createTask(ctx, { boardId: board.id, title: "One" });
    const two = createTask(ctx, { boardId: board.id, title: "Two" });
    const original = new Map([
      [one.id, must(getTask(ctx, one.id)).position],
      [two.id, must(getTask(ctx, two.id)).position],
    ]);

    const result = bulkUpdateTasks(ctx, [one.id, two.id], { stageId: must(doing).id });
    expect(must(getTask(ctx, one.id)).position).not.toBe(original.get(one.id));
    expect(must(getTask(ctx, two.id)).position).not.toBe(original.get(two.id));

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone.status).toBe("undone");
    for (const id of [one.id, two.id]) {
      const task = must(getTask(ctx, id));
      expect(task.stageId).toBe(must(backlog).id);
      expect(task.position).toBe(original.get(id));
    }
  });

  it("refuses bulk requests that mix complete, reopen or delete with other fields", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Mixed" });
    const task = createTask(ctx, { boardId: board.id, title: "Task" });
    const patches: BulkPatch[] = [
      { complete: true, priority: "high" },
      { reopen: true, dueAt: "2026-11-02" },
      { delete: true, priority: "low" },
      { complete: true, reopen: true },
      { complete: true, delete: true },
      { reopen: true, delete: true },
    ];
    for (const patch of patches) {
      expectError(() => bulkUpdateTasks(ctx, [task.id], patch), "invalid");
    }
    expectError(
      () => bulkUpdateTasks(ctx, [task.id], { complete: true, priority: "high" }, { dryRun: true }),
      "invalid",
    );
    expect(getTask(ctx, task.id)).toMatchObject({ status: "open", priority: "none" });
  });

  it("undoes a bulk completion that spawned occurrences for repeating subtasks", () => {
    const ctx = createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    const board = createBoard(ctx, { name: "Bulk spawn" });
    const parent = createTask(ctx, { boardId: board.id, title: "Parent" });
    const first = createTask(ctx, {
      boardId: board.id,
      title: "Step A",
      parentTaskId: parent.id,
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    const second = createTask(ctx, {
      boardId: board.id,
      title: "Step B",
      parentTaskId: parent.id,
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    const result = bulkUpdateTasks(ctx, [parent.id], { complete: true });
    const occurrenceA = must(getTask(ctx, first.id)).nextTaskId;
    const occurrenceB = must(getTask(ctx, second.id)).nextTaskId;
    expect(occurrenceA).toBeTruthy();
    expect(occurrenceB).toBeTruthy();

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone).toEqual({ undone: true, tasks: 3, skipped: [], status: "undone" });
    expect(getTask(ctx, parent.id)?.status).toBe("open");
    expect(getTask(ctx, first.id)?.status).toBe("open");
    expect(getTask(ctx, second.id)?.status).toBe("open");
    expect(getTask(ctx, first.id)?.nextTaskId).toBeNull();
    expect(getTask(ctx, second.id)?.nextTaskId).toBeNull();
    expect(getTask(ctx, occurrenceA as string)).toBeNull();
    expect(getTask(ctx, occurrenceB as string)).toBeNull();
    expect(
      listTasks(ctx, { boardId: board.id })
        .tasks.map((t) => t.title)
        .sort(),
    ).toEqual(["Parent", "Step A", "Step B"]);
  });

  it("keeps spawned occurrences that were edited or completed before a bulk undo", () => {
    const ctx = createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    const board = createBoard(ctx, { name: "Bulk edited spawn" });
    const parent = createTask(ctx, { boardId: board.id, title: "Parent" });
    const first = createTask(ctx, {
      boardId: board.id,
      title: "Step A",
      parentTaskId: parent.id,
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    const second = createTask(ctx, {
      boardId: board.id,
      title: "Step B",
      parentTaskId: parent.id,
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    const result = bulkUpdateTasks(ctx, [parent.id], { complete: true });
    const occurrenceA = must(getTask(ctx, first.id)).nextTaskId as string;
    const occurrenceB = must(getTask(ctx, second.id)).nextTaskId as string;
    updateTask(ctx, occurrenceA, { title: "Edited occurrence" });
    completeTask(ctx, occurrenceB);

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone.status).toBe("partially_undone");
    expect(undone.skipped).toEqual(["__spawned", "__spawned"]);
    expect(getTask(ctx, parent.id)?.status).toBe("open");
    expect(getTask(ctx, first.id)?.status).toBe("open");
    expect(getTask(ctx, second.id)?.status).toBe("open");
    expect(getTask(ctx, occurrenceA)?.title).toBe("Edited occurrence");
    expect(getTask(ctx, occurrenceB)?.status).toBe("done");
  });

  it("skips operations whose field changed since the batch and reports them", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Changed" });
    const task = createTask(ctx, { boardId: board.id, title: "Task" });
    const result = bulkUpdateTasks(ctx, [task.id], { priority: "high" });
    updateTask(ctx, task.id, { priority: "low" });

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone.undone).toBe(true);
    expect(undone.status).toBe("partially_undone");
    expect(undone.skipped).toEqual(["priority"]);
    expect(getTask(ctx, task.id)?.priority).toBe("low");
  });

  it("bulk deletes and restores through the trash batch", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Bulk delete" });
    const task = createTask(ctx, { boardId: board.id, title: "Gone" });
    const result = bulkUpdateTasks(ctx, [task.id], { delete: true });
    expect(getTask(ctx, task.id)).toBeNull();
    expect(listTrash(ctx).items[0]).toMatchObject({ type: "task", id: task.id });

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone.status).toBe("undone");
    expect(getTask(ctx, task.id)?.title).toBe("Gone");
    expect(listTrash(ctx).total).toBe(0);
  });

  it("undoes a board move even when a source property or option was deleted since, restoring the rest", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha Undo" });
    const beta = createBoard(ctx, { name: "Beta Undo" });
    const textProp = createProperty(ctx, alpha.id, { name: "Summary", type: "text" });
    const tags = createProperty(ctx, alpha.id, {
      name: "Tags",
      type: "multi_select",
      options: [{ name: "Alpha" }, { name: "Beta" }],
    });
    const [alphaOpt, betaOpt] = tags.options;
    if (!alphaOpt || !betaOpt) throw new Error("options missing");
    const task = createTask(ctx, {
      boardId: alpha.id,
      title: "Moving",
      properties: { Summary: "keep? deleted", Tags: ["Alpha", "Beta"] },
    });

    const result = bulkUpdateTasks(ctx, [task.id], { boardId: beta.id });
    deleteProperty(ctx, textProp.id);
    updateProperty(ctx, tags.id, { options: [{ id: betaOpt.id, name: "Beta" }] });

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone.undone).toBe(true);
    expect(undone.status).toBe("partially_undone");
    expect(undone.skipped).toContain("properties");
    const restored = must(getTask(ctx, task.id));
    expect(restored.boardId).toBe(alpha.id);
    expect(restored.properties).toEqual({ [tags.id]: [betaOpt.id] });
  });

  it("keeps matching properties by name/type and option name on a board move, drops the rest, and undo restores all values", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha Props" });
    const beta = createBoard(ctx, { name: "Beta Props" });
    const alphaArea = createProperty(ctx, alpha.id, {
      name: "Area",
      type: "select",
      options: [{ name: "Backend" }],
    });
    const betaArea = createProperty(ctx, beta.id, {
      name: "Area",
      type: "select",
      options: [{ name: "Backend" }],
    });
    createProperty(ctx, alpha.id, { name: "OnlyAlpha", type: "text" });
    createProperty(ctx, alpha.id, { name: "Points", type: "number" });
    createProperty(ctx, beta.id, { name: "Points", type: "text" });
    const alphaBackend = alphaArea.options[0];
    const betaBackend = betaArea.options[0];
    if (!alphaBackend || !betaBackend) throw new Error("options missing");
    const task = createTask(ctx, {
      boardId: alpha.id,
      title: "Moving",
      properties: { Area: "Backend", OnlyAlpha: "drop me", Points: 4 },
    });
    const original = { ...task.properties };

    const result = bulkUpdateTasks(ctx, [task.id], { boardId: beta.id });
    const moved = must(getTask(ctx, task.id));
    expect(moved.boardId).toBe(beta.id);
    expect(moved.properties).toEqual({ [betaArea.id]: betaBackend.id });
    const movedEvent = listActivity(ctx, { taskId: task.id, limit: 50 }).find(
      (entry) => entry.action === "task.moved",
    );
    expect(JSON.stringify(movedEvent)).toContain('"OnlyAlpha":{"from":"drop me","to":null}');
    expect(JSON.stringify(movedEvent)).toContain('"Points":{"from":4,"to":null}');
    expect(movedEvent?.details).not.toMatchObject({
      changes: { properties: { Area: { from: "Backend", to: null } } },
    });

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone.status).toBe("undone");
    const restored = must(getTask(ctx, task.id));
    expect(restored.boardId).toBe(alpha.id);
    expect(restored.properties).toEqual(original);
  });
});

describe("trash and stage deletion", () => {
  it("cascades a board delete to stages, tasks and comments, refuses the default board, and restores", () => {
    const ctx = createTestCtx();
    const keep = createBoard(ctx, { name: "Keep" });
    expect(keep.isDefault).toBe(true);
    expectError(() => deleteBoard(ctx, keep.id), "conflict");

    const board = createBoard(ctx, { name: "Cascade" });
    const task = createTask(ctx, { boardId: board.id, title: "Task" });
    createComment(ctx, task.id, "Note");

    expect(deleteBoard(ctx, board.id)).toBe(true);
    expect(listTrash(ctx).items).toEqual([
      expect.objectContaining({ type: "board", id: board.id, label: "Cascade" }),
    ]);

    restoreBoard(ctx, board.id);
    expect(getTask(ctx, task.id)?.title).toBe("Task");
    expect(listStages(ctx, board.id)).toHaveLength(3);
    expect(listTrash(ctx).total).toBe(0);
  });

  it("moves tasks when a stage is deleted and undo restores the column and cards", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Columns" });
    const [backlog, doing] = board.stages;
    const one = createTask(ctx, { boardId: board.id, title: "One", stageId: must(doing).id });
    const two = createTask(ctx, { boardId: board.id, title: "Two", stageId: must(doing).id });

    const result = deleteStage(ctx, must(doing).id, { moveTo: must(backlog).id });
    expect(result).toMatchObject({ deleted: true, movedTasks: 2, movedTasksTo: must(backlog).id });
    expect(listStages(ctx, board.id).map((s) => s.name)).toEqual(["Backlog", "Done"]);
    expect(getTask(ctx, one.id)?.stageId).toBe(must(backlog).id);

    const undone = undoBatch(ctx, result.batchId);
    expect(undone.status).toBe("undone");
    expect(listStages(ctx, board.id).map((s) => s.name)).toEqual(["Backlog", "Doing", "Done"]);
    expect(getTask(ctx, one.id)?.stageId).toBe(must(doing).id);
    expect(getTask(ctx, two.id)?.stageId).toBe(must(doing).id);
  });

  it("hard-deletes expired batches and keeps purged board keys retired", () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const ctx = createTestCtx({ now: () => now });
    createBoard(ctx, { name: "Default" });
    const board = createBoard(ctx, { name: "Purg" });
    expect(board.key).toBe("PUR");
    const task = createTask(ctx, { boardId: board.id, title: "Task" });
    deleteBoard(ctx, board.id);
    expect(listTrash(ctx).total).toBe(1);
    expect(purgeTrash(ctx, 30)).toBe(0);

    now = new Date("2026-02-15T00:00:00.000Z");
    const removed = purgeTrash(ctx, 30);
    expect(removed).toBeGreaterThan(0);
    expect(listTrash(ctx).total).toBe(0);
    expect(ctx.db.select().from(tasksTable).all()).toHaveLength(0);

    const recreated = createBoard(ctx, { name: "Purg" });
    expect(recreated.key).toBe("PUR2");
    expect(getTask(ctx, task.id)).toBeNull();
  });
});
