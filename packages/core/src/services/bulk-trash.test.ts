import { describe, expect, it } from "vitest";
import {
  type BulkPatch,
  boardProperties as boardPropertiesTable,
  boardStages as boardStagesTable,
  boards as boardsTable,
  bulkUpdateTasks,
  completeTask,
  confirmReminders,
  createBoard,
  createComment,
  createLabel,
  createProperty,
  createTask,
  createTestCtx,
  deleteBoard,
  deleteProperty,
  deleteStage,
  deleteTask,
  fireDueReminders,
  getTask,
  labels as labelsTable,
  listActivity,
  listStages,
  listSubtasks,
  listTasks,
  listTrash,
  moveTask,
  purgeTrash,
  reopenTask,
  restoreBoard,
  restoreTask,
  ServiceError,
  setTaskLabels,
  taskActivity as taskActivityTable,
  taskBatches as taskBatchesTable,
  taskDependencies as taskDependenciesTable,
  taskLabels as taskLabelsTable,
  taskPropertyValues as taskPropertyValuesTable,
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

function expectUndoRule(ctx: ReturnType<typeof createTestCtx>): void {
  const boards = ctx.db.select().from(boardsTable).all();
  const boardById = new Map(boards.map((board) => [board.id, board]));
  const stages = ctx.db.select().from(boardStagesTable).all();
  const stageById = new Map(stages.map((stage) => [stage.id, stage]));
  const labels = ctx.db.select().from(labelsTable).all();
  const labelById = new Map(labels.map((label) => [label.id, label]));
  const properties = ctx.db.select().from(boardPropertiesTable).all();
  const propertyById = new Map(properties.map((property) => [property.id, property]));
  const tasks = ctx.db.select().from(tasksTable).all();
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  for (const task of tasks) {
    if (!task.deletedAt) {
      expect(boardById.get(task.boardId)?.deletedAt ?? null).toBeNull();
    }
    if (task.parentTaskId) {
      expect(taskById.get(task.parentTaskId)?.boardId).toBe(task.boardId);
    }
    if (task.stageId) {
      const stage = stageById.get(task.stageId);
      expect(stage?.boardId).toBe(task.boardId);
      if (!task.deletedAt) expect(stage?.deletedAt ?? null).toBeNull();
    }
  }
  for (const row of ctx.db.select().from(taskLabelsTable).all()) {
    expect(labelById.get(row.labelId)?.boardId).toBe(taskById.get(row.taskId)?.boardId);
  }
  for (const row of ctx.db.select().from(taskPropertyValuesTable).all()) {
    expect(propertyById.get(row.propertyId)?.boardId).toBe(taskById.get(row.taskId)?.boardId);
  }
  for (const row of ctx.db.select().from(taskDependenciesTable).all()) {
    expect(taskById.get(row.dependsOnId)?.boardId).toBe(taskById.get(row.taskId)?.boardId);
  }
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
    expectUndoRule(ctx);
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
    expect(undone.skipped).toEqual(["nextTaskId", "nextTaskId"]);
    expect(getTask(ctx, parent.id)?.status).toBe("open");
    expect(getTask(ctx, first.id)?.status).toBe("open");
    expect(getTask(ctx, second.id)?.status).toBe("open");
    expect(getTask(ctx, occurrenceA)?.title).toBe("Edited occurrence");
    expect(getTask(ctx, occurrenceB)?.status).toBe("done");
  });

  it("keeps edited spawned occurrences live on bulk undo and reports nextTaskId", () => {
    const cases = [
      "subtask added",
      "existing task moved under occurrence",
      "copied subtask edited",
      "copied subtask commented on",
      "outside task depends on occurrence",
      "moved board with its parent",
    ] as const;
    for (const kind of cases) {
      const ctx = createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
      const alpha = createBoard(ctx, { name: `Alpha ${kind}` });
      const beta = createBoard(ctx, { name: `Beta ${kind}` });
      const parent = createTask(ctx, { boardId: alpha.id, title: "Parent" });
      const source = createTask(ctx, {
        boardId: alpha.id,
        title: "Daily",
        parentTaskId: parent.id,
        dueAt: "2026-11-01",
        recurrence: "daily",
      });
      createTask(ctx, {
        boardId: alpha.id,
        title: "Step",
        parentTaskId: source.id,
        dueAt: "2026-11-01",
      });
      const result = bulkUpdateTasks(ctx, [source.id], { complete: true });
      const occurrenceId = must(getTask(ctx, source.id)).nextTaskId as string;
      const copied = must(listSubtasks(ctx, occurrenceId)[0]);
      let editedTaskId = copied.id;
      let editedTaskTitle = copied.title ?? "";

      if (kind === "subtask added") {
        const added = createTask(ctx, {
          boardId: alpha.id,
          title: "Added after spawn",
          parentTaskId: occurrenceId,
        });
        editedTaskId = added.id;
        editedTaskTitle = "Added after spawn";
      } else if (kind === "existing task moved under occurrence") {
        const existing = createTask(ctx, { boardId: alpha.id, title: "Moved in" });
        moveTask(ctx, existing.id, { parentTaskId: occurrenceId });
        editedTaskId = existing.id;
        editedTaskTitle = "Moved in";
      } else if (kind === "copied subtask edited") {
        editedTaskTitle = "Edited copy";
        updateTask(ctx, copied.id, { title: editedTaskTitle });
      } else if (kind === "copied subtask commented on") {
        createComment(ctx, copied.id, "A note on the copy");
      } else if (kind === "outside task depends on occurrence") {
        const outside = createTask(ctx, { boardId: alpha.id, title: "Waiting outside" });
        updateTask(ctx, outside.id, { addDependsOn: [occurrenceId] });
        editedTaskId = outside.id;
        editedTaskTitle = "Waiting outside";
      } else {
        moveTask(ctx, parent.id, { boardId: beta.id });
      }

      const undone = undoBatch(ctx, must(result.batchId));
      expect(undone.status, kind).toBe("partially_undone");
      expect(undone.skipped, kind).toEqual(["nextTaskId"]);
      expect(getTask(ctx, source.id)?.status, kind).toBe("open");
      expect(getTask(ctx, source.id)?.nextTaskId, kind).toBe(occurrenceId);
      expect(getTask(ctx, occurrenceId), kind).toMatchObject({ title: "Daily" });
      expect(getTask(ctx, copied.id), kind).toMatchObject({
        title: kind === "copied subtask edited" ? "Edited copy" : "Step",
      });
      expect(getTask(ctx, editedTaskId, { includeTrashed: true }), kind).toMatchObject({
        title: editedTaskTitle,
      });
      expect(getTask(ctx, editedTaskId), kind).not.toBeNull();
      if (kind === "existing task moved under occurrence") {
        expect(getTask(ctx, editedTaskId)?.parentTaskId, kind).toBe(occurrenceId);
      } else if (kind === "copied subtask edited") {
        expect(getTask(ctx, copied.id)?.title, kind).toBe("Edited copy");
      } else if (kind === "copied subtask commented on") {
        expect(
          listActivity(ctx, { taskId: copied.id, limit: 50 }).some(
            (entry) => entry.action === "task_comment.created",
          ),
          kind,
        ).toBe(true);
      } else if (kind === "outside task depends on occurrence") {
        expect(
          must(getTask(ctx, editedTaskId)).dependsOn.map((item) => item.id),
          kind,
        ).toEqual([occurrenceId]);
      } else if (kind === "moved board with its parent") {
        expect(getTask(ctx, parent.id)?.boardId, kind).toBe(beta.id);
        expect(getTask(ctx, occurrenceId)?.boardId, kind).toBe(beta.id);
      }
    }

    const ctx = createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    const board = createBoard(ctx, { name: "Untouched spawn" });
    const source = createTask(ctx, {
      boardId: board.id,
      title: "Daily",
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    createTask(ctx, {
      boardId: board.id,
      title: "Copied step",
      parentTaskId: source.id,
      dueAt: "2026-11-01",
    });
    const result = bulkUpdateTasks(ctx, [source.id], { complete: true });
    const occurrenceId = must(getTask(ctx, source.id)).nextTaskId as string;
    const copiedId = must(listSubtasks(ctx, occurrenceId)[0]).id;
    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone).toEqual({ undone: true, tasks: 2, skipped: [], status: "undone" });
    expect(getTask(ctx, source.id)?.nextTaskId).toBeNull();
    expect(getTask(ctx, occurrenceId)).toBeNull();
    expect(listTrash(ctx).items).toContainEqual(expect.objectContaining({ type: "task", id: occurrenceId }));
    const trashedCopy = ctx.db
      .select()
      .from(tasksTable)
      .all()
      .find((row) => row.id === copiedId);
    expect(trashedCopy?.deletedAt).not.toBeNull();
    expect(trashedCopy?.deleteBatchId).toBe(`task:${occurrenceId}`);
    restoreTask(ctx, occurrenceId);
    expect(getTask(ctx, occurrenceId)?.title).toBe("Daily");
    expect(getTask(ctx, copiedId)?.title).toBe("Copied step");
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

  it("undoes a board move with a subtask added after it moved", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha add" });
    const beta = createBoard(ctx, { name: "Beta add" });
    const task = createTask(ctx, { boardId: alpha.id, title: "Task" });
    const result = bulkUpdateTasks(ctx, [task.id], { boardId: beta.id });
    const added = createTask(ctx, {
      boardId: beta.id,
      title: "Added later",
      parentTaskId: task.id,
    });
    const addedOldIdentifier = must(getTask(ctx, added.id)).identifier;
    const taskOldIdentifier = must(getTask(ctx, task.id)).identifier;

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone.status).toBe("undone");
    expect(undone.skipped).toEqual([]);
    expect(getTask(ctx, task.id)?.boardId).toBe(alpha.id);
    expect(getTask(ctx, added.id)).toMatchObject({
      boardId: alpha.id,
      parentTaskId: task.id,
    });
    expect(getTask(ctx, taskOldIdentifier)?.id).toBe(task.id);
    expect(getTask(ctx, addedOldIdentifier)?.id).toBe(added.id);
    expectUndoRule(ctx);
  });

  it("undoes a board move with a subtask in the trash", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha trash" });
    const beta = createBoard(ctx, { name: "Beta trash" });
    const parent = createTask(ctx, { boardId: alpha.id, title: "Parent" });
    const child = createTask(ctx, {
      boardId: alpha.id,
      title: "Trashed child",
      parentTaskId: parent.id,
    });
    deleteTask(ctx, child.id);
    const result = bulkUpdateTasks(ctx, [parent.id], { boardId: beta.id });

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone.status).toBe("undone");
    expect(undone.skipped).toEqual([]);
    expect(getTask(ctx, parent.id)?.boardId).toBe(alpha.id);
    restoreTask(ctx, child.id);
    const restored = must(getTask(ctx, child.id));
    expect(restored.boardId).toBe(alpha.id);
    expect(restored.parentTaskId).toBe(parent.id);
    expect(restored.identifier.startsWith(alpha.key)).toBe(true);
    expectUndoRule(ctx);
  });

  it("skips undoing a board move for a task reparented under another board", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha parent" });
    const beta = createBoard(ctx, { name: "Beta parent" });
    const betaParent = createTask(ctx, { boardId: beta.id, title: "Beta parent task" });
    const task = createTask(ctx, { boardId: alpha.id, title: "Moved then reparented" });
    const child = createTask(ctx, {
      boardId: alpha.id,
      title: "Follows its parent",
      parentTaskId: task.id,
    });
    const result = bulkUpdateTasks(ctx, [task.id], { boardId: beta.id });
    moveTask(ctx, task.id, { parentTaskId: betaParent.id });

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone.status).toBe("partially_undone");
    expect(undone.skipped).toContain("boardId");
    expect(getTask(ctx, task.id)).toMatchObject({
      boardId: beta.id,
      parentTaskId: betaParent.id,
    });
    expect(getTask(ctx, child.id)).toMatchObject({
      boardId: beta.id,
      parentTaskId: task.id,
    });
    expectUndoRule(ctx);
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
    expectUndoRule(ctx);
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
    expectUndoRule(ctx);
  });

  it("skips restoring old-board properties when the task stayed on the other board as a subtask", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha property" });
    const beta = createBoard(ctx, { name: "Beta property" });
    createProperty(ctx, alpha.id, { name: "AlphaNote", type: "text" });
    const parent = createTask(ctx, { boardId: beta.id, title: "Beta parent" });
    const task = createTask(ctx, {
      boardId: alpha.id,
      title: "Moving",
      properties: { AlphaNote: "alpha" },
    });
    const result = bulkUpdateTasks(ctx, [task.id], { boardId: beta.id });
    moveTask(ctx, task.id, { parentTaskId: parent.id });

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone.skipped).toContain("properties");
    expect(getTask(ctx, task.id)).toMatchObject({
      boardId: beta.id,
      parentTaskId: parent.id,
    });
    expect(must(getTask(ctx, task.id)).properties).toEqual({});
    expectUndoRule(ctx);
  });

  it("keeps tasks from different boards together when one became a subtask of the other", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha pair" });
    const beta = createBoard(ctx, { name: "Beta pair" });
    const gamma = createBoard(ctx, { name: "Gamma pair" });
    createProperty(ctx, alpha.id, { name: "Note", type: "text" });
    createProperty(ctx, beta.id, { name: "Note", type: "text" });
    createProperty(ctx, gamma.id, { name: "Note", type: "text" });
    const first = createTask(ctx, { boardId: alpha.id, title: "Alpha task" });
    const second = createTask(ctx, {
      boardId: beta.id,
      title: "Beta task",
      properties: { Note: "beta" },
    });
    const result = bulkUpdateTasks(ctx, [first.id, second.id], { boardId: gamma.id });
    moveTask(ctx, second.id, { parentTaskId: first.id });

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone.skipped).toContain("boardId");
    expect(getTask(ctx, first.id)).toMatchObject({ boardId: alpha.id, parentTaskId: null });
    expect(getTask(ctx, second.id)).toMatchObject({
      boardId: alpha.id,
      parentTaskId: first.id,
    });
    expectUndoRule(ctx);
  });

  it("falls back to the old board's first stage when the old stage was deleted before undo", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha stage" });
    const beta = createBoard(ctx, { name: "Beta stage" });
    const [backlog, doing] = alpha.stages;
    const task = createTask(ctx, {
      boardId: alpha.id,
      title: "Moving",
      stageId: must(doing).id,
    });
    const result = bulkUpdateTasks(ctx, [task.id], { boardId: beta.id });
    deleteStage(ctx, must(doing).id, { moveTo: must(backlog).id });

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone.skipped).toContain("stageId");
    expect(getTask(ctx, task.id)).toMatchObject({
      boardId: alpha.id,
      stageId: must(backlog).id,
    });
    expectUndoRule(ctx);
  });

  it("gives a detached child a live stage of the old board when undo moves it back", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha detached" });
    const beta = createBoard(ctx, { name: "Beta detached" });
    const gamma = createBoard(ctx, { name: "Gamma detached" });
    const alphaFirst = alpha.stages[0];
    const betaDoing = beta.stages[1];
    if (!alphaFirst || !betaDoing) throw new Error("stages missing");
    const parent = createTask(ctx, { boardId: alpha.id, title: "Old parent" });
    const child = createTask(ctx, { boardId: alpha.id, title: "Child", parentTaskId: parent.id });
    const result = bulkUpdateTasks(ctx, [parent.id], { boardId: beta.id });
    moveTask(ctx, child.id, {
      parentTaskId: null,
      boardId: beta.id,
      stageId: betaDoing.id,
    });
    moveTask(ctx, parent.id, { boardId: gamma.id });

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone.skipped).toContain("stageId");
    expect(getTask(ctx, child.id)).toMatchObject({
      boardId: alpha.id,
      parentTaskId: null,
      stageId: alphaFirst.id,
    });
    expectUndoRule(ctx);
  });

  it("does not move a task back to a trashed old board", () => {
    const ctx = createTestCtx();
    const beta = createBoard(ctx, { name: "Beta stays" });
    const alpha = createBoard(ctx, { name: "Alpha gone" });
    createProperty(ctx, alpha.id, { name: "AlphaNote", type: "text" });
    const betaLabel = createLabel(ctx, beta.id, { name: "Beta label" });
    const task = createTask(ctx, {
      boardId: alpha.id,
      title: "Moving",
      properties: { AlphaNote: "alpha" },
    });
    const result = bulkUpdateTasks(ctx, [task.id], { boardId: beta.id });
    const moved = must(getTask(ctx, task.id));
    setTaskLabels(ctx, task.id, [betaLabel.id]);
    const betaStageId = moved.stageId;
    deleteBoard(ctx, alpha.id);

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone.skipped).toContain("boardId");
    const after = must(getTask(ctx, task.id));
    expect(after).toMatchObject({ boardId: beta.id, stageId: betaStageId });
    expect(after.labels.map((label) => label.id)).toEqual([betaLabel.id]);
    expect(after.properties).toEqual({});
    expectUndoRule(ctx);
  });

  it("undoes a board move that also changes dependencies", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha deps" });
    const beta = createBoard(ctx, { name: "Beta deps" });
    const depA = createTask(ctx, { boardId: alpha.id, title: "Dep A" });
    const depB = createTask(ctx, { boardId: beta.id, title: "Dep B" });
    const task = createTask(ctx, {
      boardId: alpha.id,
      title: "Moving",
      dependsOn: [depA.id],
    });

    const result = bulkUpdateTasks(ctx, [task.id], {
      boardId: beta.id,
      addDependsOn: [depB.id],
    });
    expect(must(getTask(ctx, task.id)).boardId).toBe(beta.id);
    expect(
      ctx.db
        .select()
        .from(taskDependenciesTable)
        .all()
        .filter((row) => row.taskId === task.id)
        .map((row) => row.dependsOnId),
    ).toEqual([depB.id]);

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone).toEqual({ undone: true, tasks: 1, skipped: [], status: "undone" });
    expect(must(getTask(ctx, task.id)).boardId).toBe(alpha.id);
    expect(
      ctx.db
        .select()
        .from(taskDependenciesTable)
        .all()
        .filter((row) => row.taskId === task.id)
        .map((row) => row.dependsOnId),
    ).toEqual([depA.id]);
    expectUndoRule(ctx);
  });

  it("undoes a board and label change for a parent and child selected in either order", () => {
    for (const childFirst of [false, true]) {
      const ctx = createTestCtx();
      const alpha = createBoard(ctx, { name: "Alpha labels" });
      const beta = createBoard(ctx, { name: "Beta labels" });
      const oldLabel = createLabel(ctx, alpha.id, { name: "Old" });
      const newLabel = createLabel(ctx, beta.id, { name: "New" });
      const parent = createTask(ctx, { boardId: alpha.id, title: "Parent" });
      const child = createTask(ctx, {
        boardId: alpha.id,
        title: "Child",
        parentTaskId: parent.id,
      });
      setTaskLabels(ctx, parent.id, [oldLabel.id]);
      setTaskLabels(ctx, child.id, [oldLabel.id]);

      const ids = childFirst ? [child.id, parent.id] : [parent.id, child.id];
      const result = bulkUpdateTasks(ctx, ids, {
        boardId: beta.id,
        addLabelIds: [newLabel.id],
      });
      for (const id of [parent.id, child.id]) {
        expect(getTask(ctx, id)?.boardId).toBe(beta.id);
        expect(must(getTask(ctx, id)).labels.map((label) => label.id)).toEqual([newLabel.id]);
      }

      const undone = undoBatch(ctx, must(result.batchId));
      expect(undone).toEqual({ undone: true, tasks: 2, skipped: [], status: "undone" });
      for (const id of [parent.id, child.id]) {
        expect(getTask(ctx, id)?.boardId).toBe(alpha.id);
        expect(must(getTask(ctx, id)).labels.map((label) => label.id)).toEqual([oldLabel.id]);
      }
      expectUndoRule(ctx);
    }
  });

  it("restores labels, properties and dependencies of a trashed descendant on a board move undo", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha trashed values" });
    const beta = createBoard(ctx, { name: "Beta trashed values" });
    const label = createLabel(ctx, alpha.id, { name: "Keep" });
    const note = createProperty(ctx, alpha.id, { name: "Note", type: "text" });
    const dep = createTask(ctx, { boardId: alpha.id, title: "Old dependency" });
    const parent = createTask(ctx, { boardId: alpha.id, title: "Parent" });
    const child = createTask(ctx, {
      boardId: alpha.id,
      title: "Trashed child",
      parentTaskId: parent.id,
      labelIds: [label.id],
      properties: { Note: "old value" },
      dependsOn: [dep.id],
    });
    deleteTask(ctx, child.id);

    const result = bulkUpdateTasks(ctx, [parent.id], { boardId: beta.id });
    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone).toEqual({ undone: true, tasks: 2, skipped: [], status: "undone" });
    restoreTask(ctx, child.id);
    const restored = must(getTask(ctx, child.id));
    expect(restored).toMatchObject({ boardId: alpha.id, parentTaskId: parent.id });
    expect(restored.labels.map((item) => item.id)).toEqual([label.id]);
    expect(restored.properties).toEqual({ [note.id]: "old value" });
    expect(restored.dependsOn.map((item) => item.id)).toEqual([dep.id]);
    expectUndoRule(ctx);
  });

  it("restores a trashed task's dependency on a moved task", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha watcher" });
    const beta = createBoard(ctx, { name: "Beta watcher" });
    const moved = createTask(ctx, { boardId: alpha.id, title: "Moved" });
    const watcher = createTask(ctx, {
      boardId: alpha.id,
      title: "Trashed watcher",
      dependsOn: [moved.id],
    });
    deleteTask(ctx, watcher.id);

    const result = bulkUpdateTasks(ctx, [moved.id], { boardId: beta.id });
    expect(
      ctx.db
        .select()
        .from(taskDependenciesTable)
        .all()
        .filter((row) => row.taskId === watcher.id),
    ).toEqual([]);

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone).toEqual({ undone: true, tasks: 2, skipped: [], status: "undone" });
    restoreTask(ctx, watcher.id);
    expect(must(getTask(ctx, watcher.id)).dependsOn.map((item) => item.id)).toEqual([moved.id]);
    expectUndoRule(ctx);
  });

  it("completes a parent and recurring child in either id order and restores exactly on undo", () => {
    const run = (childFirst: boolean) => {
      const ctx = createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
      const board = createBoard(ctx, { name: childFirst ? "Child first" : "Parent first" });
      const parent = createTask(ctx, { boardId: board.id, title: "Parent" });
      const child = createTask(ctx, {
        boardId: board.id,
        title: "Child",
        parentTaskId: parent.id,
        dueAt: "2026-11-01",
        recurrence: "daily",
      });
      const ids = childFirst ? [child.id, parent.id] : [parent.id, child.id];
      const result = bulkUpdateTasks(ctx, ids, { complete: true });
      const live = listTasks(ctx, { boardId: board.id }).tasks;
      const childRow = must(getTask(ctx, child.id));
      const occurrenceId = childRow.nextTaskId;
      expect(occurrenceId).toBeTruthy();
      expect(getTask(ctx, parent.id)).toMatchObject({ status: "done", nextTaskId: null });
      expect(childRow.status).toBe("done");
      expect(getTask(ctx, must(occurrenceId))?.status).toBe("open");
      expect(live.map((task) => task.title).sort()).toEqual(["Child", "Child", "Parent"]);

      const undone = undoBatch(ctx, must(result.batchId));
      expect(undone).toEqual({ undone: true, tasks: 2, skipped: [], status: "undone" });
      expect(
        listTasks(ctx, { boardId: board.id })
          .tasks.map((task) => task.title)
          .sort(),
      ).toEqual(["Child", "Parent"]);
      expect(getTask(ctx, parent.id)).toMatchObject({ status: "open", nextTaskId: null });
      expect(getTask(ctx, child.id)).toMatchObject({ status: "open", nextTaskId: null });
      expect(getTask(ctx, must(occurrenceId))).toBeNull();
      return {
        liveCount: live.length,
        parentStatus: "done",
        childStatus: childRow.status,
        undoneTasks: undone.tasks,
      };
    };
    expect(run(true)).toEqual(run(false));
  });

  it("restores reminder stamps from the values that hold after undoing due date and offset", () => {
    const ctx = createTestCtx({ now: () => new Date("2026-06-01T12:00:00.000Z"), tz: "UTC" });
    const board = createBoard(ctx, { name: "Reminder undo" });
    const task = createTask(ctx, {
      boardId: board.id,
      title: "Past without reminder",
      dueAt: "2026-05-01",
    });
    expect(task).toMatchObject({ remindedAt: null, reminderSeenAt: null, remindOffset: null });
    const result = bulkUpdateTasks(ctx, [task.id], {
      dueAt: "2026-07-01",
      remindOffset: 0,
    });
    expect(undoBatch(ctx, must(result.batchId))).toEqual({
      undone: true,
      tasks: 1,
      skipped: [],
      status: "undone",
    });
    expect(getTask(ctx, task.id)).toMatchObject({
      dueAt: "2026-05-01",
      remindOffset: null,
      remindedAt: null,
      reminderSeenAt: null,
    });
  });

  it("does not restore reminder stamps from a bulk delete that was already restored by hand", () => {
    let now = new Date("2026-06-01T09:00:00.000Z");
    const ctx = createTestCtx({ now: () => now, tz: "UTC" });
    const board = createBoard(ctx, { name: "Deleted reminder" });
    const make = (title: string) =>
      createTask(ctx, {
        boardId: board.id,
        title,
        dueAt: "2026-06-01T10:00:00.000Z",
        remindOffset: 0,
      });
    const manuallyRestored = make("Restored by hand");
    const undoneInPlace = make("Undone in trash");
    now = new Date("2026-06-01T10:00:00.000Z");
    fireDueReminders(ctx, now);
    const firedAt = now.toISOString();
    now = new Date("2026-06-01T12:00:00.000Z");
    const batch = bulkUpdateTasks(ctx, [manuallyRestored.id, undoneInPlace.id], { delete: true });
    restoreTask(ctx, manuallyRestored.id);
    expect(getTask(ctx, manuallyRestored.id)?.reminderSeenAt).not.toBeNull();
    expect(getTask(ctx, undoneInPlace.id)).toBeNull();

    const undone = undoBatch(ctx, must(batch.batchId));
    expect(undone.status).toBe("partially_undone");
    expect(getTask(ctx, manuallyRestored.id)?.reminderSeenAt).not.toBeNull();
    expect(getTask(ctx, manuallyRestored.id)?.remindedAt).toBe(firedAt);
    const restored = must(getTask(ctx, undoneInPlace.id));
    expect(restored.reminderSeenAt).toBeNull();
    expect(restored.remindedAt).toBe(firedAt);
  });

  it("reports a dependency added after a board move when undo removes it", () => {
    const ctx = createTestCtx();
    const alpha = createBoard(ctx, { name: "Alpha dep undo" });
    const beta = createBoard(ctx, { name: "Beta dep undo" });
    const moved = createTask(ctx, { boardId: alpha.id, title: "Moved" });
    const result = bulkUpdateTasks(ctx, [moved.id], { boardId: beta.id });
    const owner = createTask(ctx, { boardId: beta.id, title: "Beta owner" });
    updateTask(ctx, owner.id, { addDependsOn: [moved.id] });
    expect(must(getTask(ctx, owner.id)).dependsOn.map((item) => item.id)).toEqual([moved.id]);

    const undone = undoBatch(ctx, must(result.batchId));
    expect(undone.skipped).toEqual(["dependsOn"]);
    expect(getTask(ctx, moved.id)?.boardId).toBe(alpha.id);
    expect(must(getTask(ctx, owner.id)).dependsOn).toEqual([]);
    expectUndoRule(ctx);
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

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function stateSnapshot(
  ctx: ReturnType<typeof createTestCtx>,
  excludeTaskIds: Set<string> = new Set(),
): string {
  const sortById = <T extends Record<string, unknown>>(rows: T[], keys: (keyof T)[]): T[] =>
    [...rows].sort((a, b) => {
      for (const key of keys) {
        const diff = String(a[key]).localeCompare(String(b[key]));
        if (diff) return diff;
      }
      return 0;
    });
  const tasks = sortById(
    ctx.db
      .select()
      .from(tasksTable)
      .all()
      .filter((row) => !excludeTaskIds.has(row.id))
      .map(({ updatedAt: _updatedAt, ...row }) => row),
    ["id"],
  );
  const labels = sortById(
    ctx.db
      .select()
      .from(taskLabelsTable)
      .all()
      .filter((row) => !excludeTaskIds.has(row.taskId)),
    ["taskId", "labelId"],
  );
  const values = sortById(
    ctx.db
      .select()
      .from(taskPropertyValuesTable)
      .all()
      .filter((row) => !excludeTaskIds.has(row.taskId)),
    ["taskId", "propertyId"],
  );
  const dependencies = sortById(
    ctx.db
      .select()
      .from(taskDependenciesTable)
      .all()
      .filter((row) => !excludeTaskIds.has(row.taskId) && !excludeTaskIds.has(row.dependsOnId)),
    ["taskId", "dependsOnId"],
  );
  return JSON.stringify({ tasks, labels, values, dependencies });
}

function spawnedOccurrenceTreeIds(ctx: ReturnType<typeof createTestCtx>, batchId: string): Set<string> {
  const batch = ctx.db
    .select()
    .from(taskBatchesTable)
    .all()
    .find((row) => row.id === batchId);
  const roots = new Set(
    (batch?.ops ?? [])
      .filter((op) => op.field === "__spawned" && typeof op.to === "string")
      .map((op) => op.to as string),
  );
  const rows = ctx.db
    .select({ id: tasksTable.id, parentTaskId: tasksTable.parentTaskId, deletedAt: tasksTable.deletedAt })
    .from(tasksTable)
    .all();
  const deleted = new Map(rows.map((row) => [row.id, row.deletedAt !== null]));
  const out = new Set<string>();
  for (const root of roots) {
    if (deleted.get(root)) out.add(root);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) {
      if (row.parentTaskId && out.has(row.parentTaskId) && deleted.get(row.id) && !out.has(row.id)) {
        out.add(row.id);
        changed = true;
      }
    }
  }
  return out;
}

const PUBLIC_TASK_FIELDS = new Set([
  "id",
  "title",
  "notes",
  "number",
  "boardId",
  "identifier",
  "stageId",
  "status",
  "priority",
  "dueAt",
  "dueHasTime",
  "remindOffset",
  "remindAt",
  "remindedAt",
  "reminderSeenAt",
  "recurrence",
  "recurrenceDay",
  "recurrenceClock",
  "parentTaskId",
  "position",
  "completedAt",
  "createdBy",
  "nextTaskId",
  "labels",
  "dependsOn",
  "requiredBy",
  "mentions",
  "openDependencies",
  "properties",
  "agentChanged",
  "needsYou",
  "progress",
  "createdAt",
  "updatedAt",
  "deletedAt",
]);

function runRandomSeed(seed: number, withEdits: boolean): void {
  const rng = mulberry32(seed);
  const pick = <T>(items: T[]): T => {
    if (!items.length) throw new Error("cannot pick from an empty list");
    return items[Math.floor(rng() * items.length)] as T;
  };
  const shuffle = <T>(items: T[]): T[] => {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [out[i], out[j]] = [out[j] as T, out[i] as T];
    }
    return out;
  };
  let now = new Date("2026-06-01T09:00:00.000Z");
  const ctx = createTestCtx({ now: () => now, tz: "UTC" });
  const alpha = createBoard(ctx, { name: "Alpha fuzz" });
  const beta = createBoard(ctx, { name: "Beta fuzz" });
  const boardSetup = [alpha, beta].map((board, index) => ({
    board,
    labels: [createLabel(ctx, board.id, { name: "One" }), createLabel(ctx, board.id, { name: "Two" })],
    note: createProperty(ctx, board.id, { name: "Note", type: "text" }),
    points: createProperty(ctx, board.id, { name: "Points", type: "number" }),
    tag: createProperty(ctx, board.id, {
      name: "Tag",
      type: "select",
      options: [{ name: "Red" }, { name: "Blue" }],
    }),
    tags: createProperty(ctx, board.id, {
      name: "Tags",
      type: "multi_select",
      options: [{ name: "A" }, { name: "B" }, { name: "C" }],
    }),
    when: createProperty(ctx, board.id, { name: "When", type: "date" }),
    flag: createProperty(ctx, board.id, { name: "Flag", type: "checkbox" }),
    link: createProperty(ctx, board.id, { name: "Link", type: "url" }),
    only: index === 0 ? createProperty(ctx, board.id, { name: "OnlyAlpha", type: "text" }) : null,
  }));
  type Meta = { id: string; boardId: string; parentTaskId: string | null };
  const tasks: Meta[] = [];
  const parentOf = new Map<string, string | null>();
  const createDuePool = [
    "2026-05-15",
    "2026-05-25T08:00:00.000Z",
    "2026-06-01T10:00:00.000Z",
    "2026-06-01T11:00:00.000Z",
    "2026-07-01",
    "2026-07-05T09:30:00.000Z",
  ];
  for (const setup of boardSetup) {
    const board = setup.board;
    const make = (title: string, parentTaskId: string | null): Meta => {
      const labels = setup.labels.filter(() => rng() < 0.45).map((label) => label.id);
      const dueAt = rng() < 0.25 ? null : pick(createDuePool);
      const recurrence = dueAt && rng() < 0.35 ? pick(["daily", "weekly"]) : undefined;
      const remindOffset = dueAt && rng() < 0.45 ? pick([0, 60]) : undefined;
      const properties: Record<string, unknown> = {};
      if (rng() < 0.7) properties.Note = `note ${title}`;
      if (rng() < 0.6) properties.Points = pick([1, 2.5, 42]);
      if (rng() < 0.6) properties.Tag = pick(["Red", "Blue"]);
      if (rng() < 0.55) {
        properties.Tags = shuffle(["A", "B", "C"]).slice(0, 1 + Math.floor(rng() * 3));
      }
      if (rng() < 0.5) properties.When = pick(["2026-05-01", "2026-06-15", "2026-07-20"]);
      if (rng() < 0.5) properties.Flag = pick([true, false]);
      if (rng() < 0.5) properties.Link = pick(["https://example.com/a", "http://example.com/b"]);
      if (setup.only && rng() < 0.5) properties.OnlyAlpha = `alpha ${title}`;
      const created = createTask(ctx, {
        boardId: board.id,
        title,
        parentTaskId,
        ...(parentTaskId === null ? { stageId: pick(board.stages).id } : {}),
        ...(rng() < 0.12 ? { status: "done" as const } : {}),
        priority: pick(["none", "low", "normal", "high"] as const),
        dueAt,
        ...(recurrence ? { recurrence } : {}),
        ...(remindOffset !== undefined ? { remindOffset } : {}),
        labelIds: labels,
        properties,
      });
      const meta: Meta = { id: created.id, boardId: board.id, parentTaskId };
      tasks.push(meta);
      parentOf.set(created.id, parentTaskId);
      return meta;
    };
    const rootA = make("rootA", null);
    make("rootB", null);
    const childA = make("childA", rootA.id);
    make("grandA", childA.id);
  }
  const isRelated = (a: string, b: string): boolean => {
    let current = parentOf.get(a) ?? null;
    while (current) {
      if (current === b) return true;
      current = parentOf.get(current) ?? null;
    }
    current = parentOf.get(b) ?? null;
    while (current) {
      if (current === a) return true;
      current = parentOf.get(current) ?? null;
    }
    return false;
  };
  const isDescendant = (candidate: string, ancestor: string): boolean => {
    let current = parentOf.get(candidate) ?? null;
    while (current) {
      if (current === ancestor) return true;
      current = parentOf.get(current) ?? null;
    }
    return false;
  };
  now = new Date("2026-06-01T12:00:00.000Z");
  fireDueReminders(ctx, now);
  const depMap = new Map<string, Set<string>>();
  for (let i = 0; i < tasks.length; i++) {
    if (rng() >= 0.4) continue;
    const task = tasks[i] as Meta;
    const candidates = tasks
      .slice(0, i)
      .filter((other) => other.boardId === task.boardId && !isRelated(task.id, other.id));
    if (!candidates.length) continue;
    const dependency = pick(candidates);
    updateTask(ctx, task.id, { addDependsOn: [dependency.id] });
    depMap.set(task.id, new Set([...(depMap.get(task.id) ?? []), dependency.id]));
  }
  const nonRootTasks = tasks.filter((task) => task.parentTaskId !== null);
  const trashCount = 1 + Math.floor(rng() * Math.min(3, nonRootTasks.length));
  for (const task of shuffle(nonRootTasks).slice(0, trashCount)) {
    if (getTask(ctx, task.id)) deleteTask(ctx, task.id);
  }

  const sourceSetup = pick(boardSetup);
  const otherSetup = boardSetup.find((setup) => setup.board.id !== sourceSetup.board.id) ?? sourceSetup;
  const liveRows = ctx.db
    .select()
    .from(tasksTable)
    .all()
    .filter((row) => row.deletedAt === null);
  const liveIds = new Set(liveRows.map((row) => row.id));
  const sourceLive = tasks.filter((task) => task.boardId === sourceSetup.board.id && liveIds.has(task.id));
  const selected = new Set<string>();
  let arbitrarySelection = false;
  if (rng() < 0.3) {
    arbitrarySelection = true;
    for (const task of sourceLive) {
      if (rng() < 0.5) selected.add(task.id);
    }
    if (!selected.size && sourceLive.length) selected.add(pick(sourceLive).id);
  } else {
    const liveRoots = sourceLive.filter((task) => task.parentTaskId === null);
    for (const root of shuffle(liveRoots).slice(0, rng() < 0.7 ? 2 : 1)) {
      selected.add(root.id);
      for (const task of sourceLive) {
        if (isDescendant(task.id, root.id) && rng() < 0.5) selected.add(task.id);
      }
    }
    if (!selected.size && sourceLive.length) {
      arbitrarySelection = true;
      selected.add(pick(sourceLive).id);
    }
  }
  const selectedIds = shuffle([...selected]);
  const patch: BulkPatch = {};
  const actionRoll = rng();
  if (actionRoll < 0.14) {
    patch.complete = true;
  } else if (actionRoll < 0.26) {
    patch.reopen = true;
  } else if (actionRoll < 0.38) {
    patch.delete = true;
  } else {
    let patchBoardId: string | undefined;
    if (rng() < 0.65) {
      patchBoardId = arbitrarySelection || rng() >= 0.8 ? sourceSetup.board.id : otherSetup.board.id;
    }
    const targetSetup =
      boardSetup.find((setup) => setup.board.id === (patchBoardId ?? sourceSetup.board.id)) ?? sourceSetup;
    if (patchBoardId !== undefined) patch.boardId = patchBoardId;
    if (rng() < 0.45) patch.stageId = pick(targetSetup.board.stages).id;
    if (rng() < 0.5) patch.priority = pick(["none", "low", "normal", "high"] as const);
    if (rng() < 0.55) {
      if (rng() < 0.2) {
        patch.dueAt = null;
      } else {
        patch.dueAt = pick([
          "2026-05-20",
          "2026-05-28T09:00:00.000Z",
          "2026-07-01",
          "2026-07-05T09:30:00.000Z",
        ]);
        if (rng() < 0.45) patch.recurrence = pick(["daily", "weekly", null]);
        if (rng() < 0.5) patch.remindOffset = pick([0, 60, 120, null]);
      }
    }
    const addLabels = targetSetup.labels.filter(() => rng() < 0.35).map((label) => label.id);
    if (addLabels.length) patch.addLabelIds = addLabels;
    const removeLabels = targetSetup.labels.filter(() => rng() < 0.2).map((label) => label.id);
    if (removeLabels.length) patch.removeLabelIds = removeLabels;
    const safeDependencies = liveRows.filter((row) => {
      if (row.boardId !== targetSetup.board.id || selected.has(row.id)) return false;
      if ([...selected].some((id) => isRelated(id, row.id))) return false;
      const reachable = [...(depMap.get(row.id) ?? [])];
      const seen = new Set<string>();
      while (reachable.length) {
        const id = reachable.pop() as string;
        if (seen.has(id)) continue;
        seen.add(id);
        if (selected.has(id)) return false;
        reachable.push(...(depMap.get(id) ?? []));
      }
      return true;
    });
    if (safeDependencies.length && rng() < 0.55) {
      if (rng() < 0.45) {
        patch.dependsOn = rng() < 0.35 ? [] : [pick(safeDependencies).id];
      } else {
        patch.addDependsOn = [pick(safeDependencies).id];
      }
    }
    if (rng() < 0.35) {
      const removeId = pick(tasks).id;
      if (patch.dependsOn === undefined && removeId !== patch.addDependsOn?.[0]) {
        patch.removeDependsOn = [removeId];
      }
    }
    if (!Object.keys(patch).length) patch.priority = pick(["low", "normal", "high"] as const);
  }

  const before = withEdits ? "" : stateSnapshot(ctx);
  const batch = bulkUpdateTasks(ctx, selectedIds, patch);
  if (!batch.batchId) throw new Error("bulk update did not create a batch");
  const touchedTaskIds = new Set<string>();
  const createdEdges: Array<{ taskId: string; dependsOnId: string }> = [];
  if (withEdits) {
    const liveOccurrences = () => {
      const live = ctx.db
        .select()
        .from(tasksTable)
        .all()
        .filter((row) => row.deletedAt === null);
      const nextIds = new Set(live.flatMap((row) => (row.nextTaskId ? [row.nextTaskId] : [])));
      return live.filter((row) => nextIds.has(row.id));
    };
    const liveDescendants = (rootId: string): string[] => {
      const rows = ctx.db
        .select({ id: tasksTable.id, parentTaskId: tasksTable.parentTaskId })
        .from(tasksTable)
        .all();
      const out = new Set<string>();
      let changed = true;
      while (changed) {
        changed = false;
        for (const row of rows) {
          if (row.parentTaskId && (row.parentTaskId === rootId || out.has(row.parentTaskId))) {
            if (!out.has(row.id)) {
              out.add(row.id);
              changed = true;
            }
          }
        }
      }
      return [...out];
    };
    const copiedSubtasks = (occurrenceId: string): string[] => {
      const descendants = new Set(liveDescendants(occurrenceId));
      const live = new Set(
        ctx.db
          .select({ id: tasksTable.id })
          .from(tasksTable)
          .all()
          .filter((row) => descendants.has(row.id))
          .map((row) => row.id),
      );
      const copied = ctx.db
        .select({ taskId: taskActivityTable.taskId, details: taskActivityTable.details })
        .from(taskActivityTable)
        .all()
        .filter(
          (row) =>
            row.taskId &&
            live.has(row.taskId) &&
            row.details &&
            typeof (row.details as Record<string, unknown>).from === "string",
        )
        .map((row) => row.taskId as string);
      return [...new Set(copied)];
    };
    const editCount = 1 + Math.floor(rng() * 3);
    for (let edit = 0; edit < editCount; edit++) {
      const rows = ctx.db
        .select()
        .from(tasksTable)
        .all()
        .filter((row) => row.deletedAt === null);
      if (!rows.length) break;
      const kind = Math.floor(rng() * 12);
      if (kind === 0) {
        updateTask(ctx, pick(rows).id, { priority: pick(["none", "low", "normal", "high"] as const) });
      } else if (kind === 1) {
        const dueAt = pick([
          "2026-05-20",
          "2026-05-28T09:00:00.000Z",
          "2026-07-10",
          "2026-07-12T08:15:00.000Z",
          null,
        ]);
        updateTask(ctx, pick(rows).id, {
          dueAt,
          ...(dueAt && rng() < 0.4 ? { remindOffset: pick([0, 60, null]) } : {}),
        });
      } else if (kind === 2) {
        const row = pick(rows);
        const labelIds = ctx.db
          .select()
          .from(labelsTable)
          .all()
          .filter((label) => label.boardId === row.boardId && rng() < 0.5)
          .map((label) => label.id);
        setTaskLabels(ctx, row.id, labelIds);
      } else if (kind === 3) {
        const dependencyRows = ctx.db
          .select()
          .from(taskDependenciesTable)
          .all()
          .filter((edge) => rows.some((row) => row.id === edge.taskId));
        if (dependencyRows.length && rng() < 0.7) {
          const edge = pick(dependencyRows);
          updateTask(ctx, edge.taskId, { removeDependsOn: [edge.dependsOnId] });
        } else {
          const row = pick(rows);
          const currentDeps = new Map<string, string[]>();
          for (const edge of ctx.db.select().from(taskDependenciesTable).all()) {
            currentDeps.set(edge.taskId, [...(currentDeps.get(edge.taskId) ?? []), edge.dependsOnId]);
          }
          const candidates = rows.filter((other) => {
            if (other.id === row.id || other.boardId !== row.boardId) return false;
            if (isRelated(row.id, other.id)) return false;
            const seen = new Set<string>();
            const stack = [...(currentDeps.get(other.id) ?? [])];
            while (stack.length) {
              const id = stack.pop() as string;
              if (seen.has(id)) continue;
              seen.add(id);
              if (id === row.id) return false;
              stack.push(...(currentDeps.get(id) ?? []));
            }
            return true;
          });
          if (candidates.length) updateTask(ctx, row.id, { addDependsOn: [pick(candidates).id] });
        }
      } else if (kind === 4) {
        const roots = rows.filter((row) => row.parentTaskId === null);
        if (roots.length) {
          const row = pick(roots);
          if (rng() < 0.5) {
            const other = row.boardId === alpha.id ? beta : alpha;
            moveTask(ctx, row.id, { boardId: other.id });
          } else {
            const setup =
              row.boardId === alpha.id
                ? (boardSetup[0] as (typeof boardSetup)[number])
                : (boardSetup[1] as (typeof boardSetup)[number]);
            moveTask(ctx, row.id, { stageId: pick(setup.board.stages).id });
          }
        }
      } else if (kind === 5) {
        deleteTask(ctx, pick(rows).id);
      } else if (kind === 6) {
        const openRows = rows.filter((row) => row.status === "open");
        const doneRows = rows.filter((row) => row.status === "done");
        if (openRows.length && (rng() < 0.65 || !doneRows.length)) {
          completeTask(ctx, pick(openRows).id);
        } else if (doneRows.length) {
          reopenTask(ctx, pick(doneRows).id);
        }
      } else if (kind === 7) {
        const row = pick(rows);
        const properties = ctx.db
          .select()
          .from(boardPropertiesTable)
          .all()
          .filter((property) => property.boardId === row.boardId);
        if (properties.length && rng() < 0.85) {
          const property = pick(properties);
          let value: unknown = null;
          if (property.type === "text") value = rng() < 0.7 ? `edited ${edit}` : null;
          else if (property.type === "number") value = pick([0, 7.5, -3]);
          else if (property.type === "checkbox") value = rng() < 0.5;
          else if (property.type === "date") value = pick(["2026-05-30", "2026-07-18"]);
          else if (property.type === "url") value = "https://example.com/edited";
          else if (property.type === "select" && property.options.length) {
            value = pick(property.options).id;
          } else if (property.type === "multi_select" && property.options.length) {
            value = property.options.filter(() => rng() < 0.5).map((option) => option.id);
          }
          updateTask(ctx, row.id, { properties: { [property.id]: value } });
        }
      } else if (kind === 8) {
        const pending = ctx.db
          .select()
          .from(tasksTable)
          .all()
          .filter((row) => row.deletedAt === null && row.remindedAt && !row.reminderSeenAt);
        if (pending.length) confirmReminders(ctx, [pick(pending).id]);
      } else if (kind === 9) {
        const occurrences = liveOccurrences();
        if (occurrences.length) {
          const occurrence = pick(occurrences);
          const added = createTask(ctx, {
            boardId: occurrence.boardId,
            title: `added subtask ${edit}`,
            parentTaskId: occurrence.id,
          });
          touchedTaskIds.add(occurrence.id);
          touchedTaskIds.add(added.id);
        }
      } else if (kind === 10) {
        const options = liveOccurrences().flatMap((occurrence) =>
          copiedSubtasks(occurrence.id).map((taskId) => ({ occurrence, taskId })),
        );
        if (options.length) {
          const chosen = pick(options);
          updateTask(ctx, chosen.taskId, { title: `edited copy ${edit}` });
          touchedTaskIds.add(chosen.occurrence.id);
          touchedTaskIds.add(chosen.taskId);
        }
      } else {
        const occurrences = liveOccurrences();
        if (occurrences.length) {
          const occurrence = pick(occurrences);
          const allRows = ctx.db.select().from(tasksTable).all();
          const liveRows = allRows.filter((row) => row.deletedAt === null);
          const isBelow = (candidate: string, ancestor: string): boolean => {
            let currentId = allRows.find((row) => row.id === candidate)?.parentTaskId ?? null;
            const seen = new Set<string>();
            while (currentId && !seen.has(currentId)) {
              if (currentId === ancestor) return true;
              seen.add(currentId);
              currentId = allRows.find((row) => row.id === currentId)?.parentTaskId ?? null;
            }
            return false;
          };
          const dependencyRows = ctx.db.select().from(taskDependenciesTable).all();
          const reachable = new Set<string>();
          const stack = dependencyRows
            .filter((edge) => edge.taskId === occurrence.id)
            .map((edge) => edge.dependsOnId);
          while (stack.length) {
            const id = stack.pop() as string;
            if (reachable.has(id)) continue;
            reachable.add(id);
            stack.push(
              ...dependencyRows.filter((edge) => edge.taskId === id).map((edge) => edge.dependsOnId),
            );
          }
          const candidates = liveRows.filter(
            (row) =>
              row.id !== occurrence.id &&
              row.boardId === occurrence.boardId &&
              !isBelow(row.id, occurrence.id) &&
              !isBelow(occurrence.id, row.id) &&
              !reachable.has(row.id) &&
              !dependencyRows.some((edge) => edge.taskId === row.id && edge.dependsOnId === occurrence.id),
          );
          if (candidates.length) {
            const owner = pick(candidates);
            updateTask(ctx, owner.id, { addDependsOn: [occurrence.id] });
            touchedTaskIds.add(occurrence.id);
            touchedTaskIds.add(owner.id);
            createdEdges.push({ taskId: owner.id, dependsOnId: occurrence.id });
          }
        }
      }
    }
  }
  const liveBeforeUndo = new Set(
    ctx.db
      .select({ id: tasksTable.id, deletedAt: tasksTable.deletedAt })
      .from(tasksTable)
      .all()
      .filter((row) => row.deletedAt === null)
      .map((row) => row.id),
  );
  const touchedBeforeUndo = [...touchedTaskIds].filter((id) => liveBeforeUndo.has(id));
  const edgesBeforeUndo = createdEdges.filter((edge) => {
    if (!liveBeforeUndo.has(edge.taskId) || !liveBeforeUndo.has(edge.dependsOnId)) return false;
    return ctx.db
      .select()
      .from(taskDependenciesTable)
      .all()
      .some((row) => row.taskId === edge.taskId && row.dependsOnId === edge.dependsOnId);
  });
  const undone = undoBatch(ctx, batch.batchId);
  if (!undone.undone) throw new Error("undo did not run");
  const reportedNextTask = undone.skipped.includes("nextTaskId");
  for (const taskId of touchedBeforeUndo) {
    if (!getTask(ctx, taskId) && !reportedNextTask) {
      throw new Error(`edited live task ${taskId} disappeared without a report`);
    }
  }
  for (const edge of edgesBeforeUndo) {
    const present = ctx.db
      .select()
      .from(taskDependenciesTable)
      .all()
      .some((row) => row.taskId === edge.taskId && row.dependsOnId === edge.dependsOnId);
    if (!present && !reportedNextTask) {
      throw new Error(`edited dependency ${edge.taskId}->${edge.dependsOnId} disappeared without a report`);
    }
  }
  for (const field of undone.skipped) {
    if (field.startsWith("__") || !PUBLIC_TASK_FIELDS.has(field)) {
      throw new Error(`skipped field is not public: ${field}`);
    }
  }
  expect(undone.status).toBe(undone.skipped.length ? "partially_undone" : "undone");
  if (withEdits) {
    expectUndoRule(ctx);
  } else {
    expect(undone.skipped).toEqual([]);
    expect(undone.status).toBe("undone");
    // Untouched spawned occurrences live in the trash after undo, so leave only that batch's
    // trashed occurrence subtrees out of the before/after comparison.
    const actual = stateSnapshot(ctx, spawnedOccurrenceTreeIds(ctx, batch.batchId));
    if (actual !== before) {
      const left = JSON.parse(before) as Record<string, Record<string, unknown>[]>;
      const right = JSON.parse(actual) as Record<string, Record<string, unknown>[]>;
      const diffs: string[] = [];
      const keyOf = (table: string, row: Record<string, unknown>): string =>
        table === "tasks"
          ? String(row.id)
          : table === "labels"
            ? `${String(row.taskId)}:${String(row.labelId)}`
            : table === "values"
              ? `${String(row.taskId)}:${String(row.propertyId)}`
              : `${String(row.taskId)}:${String(row.dependsOnId)}`;
      for (const table of ["tasks", "labels", "values", "dependencies"]) {
        const lmap = new Map((left[table] ?? []).map((row) => [keyOf(table, row), row]));
        const rmap = new Map((right[table] ?? []).map((row) => [keyOf(table, row), row]));
        for (const key of new Set([...lmap.keys(), ...rmap.keys()])) {
          const a = lmap.get(key);
          const b = rmap.get(key);
          if (JSON.stringify(a) === JSON.stringify(b)) continue;
          if (table === "tasks" && a && b) {
            const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
              (field) => JSON.stringify(a[field] ?? null) !== JSON.stringify(b[field] ?? null),
            );
            diffs.push(
              `task ${key} (${String(a.title)}): ${fields.map((field) => `${field} ${JSON.stringify(a[field] ?? null)} -> ${JSON.stringify(b[field] ?? null)}`).join(", ")}`,
            );
          } else {
            diffs.push(`${table} ${key}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`);
          }
        }
      }
      throw new Error(`state differs: ${diffs.slice(0, 8).join("; ")}`);
    }
  }
}

describe("random bulk undo", () => {
  const fixedSeeds = [
    0x5eed1234, 0x5eed1235, 0x5eed1236, 0x5eed1237, 0x5eed1238, 0x5eed1239, 0x5eed123a, 0x5eed123b,
    0x5eed123c, 0x5eed123d,
  ];
  // Set BULK_FUZZ_START and BULK_FUZZ_COUNT to run a wider fuzz range instead of these seeds.
  const start = process.env.BULK_FUZZ_START;
  const count = process.env.BULK_FUZZ_COUNT;
  const seeds =
    start !== undefined && count !== undefined
      ? Array.from({ length: Number(count) }, (_, index) => Number(start) + index)
      : fixedSeeds;
  it(
    "restores random bulk changes exactly and preserves later edits when undo skips them",
    () => {
      for (const seed of seeds) {
        for (const withEdits of [false, true]) {
          try {
            runRandomSeed(seed, withEdits);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            throw new Error(`seed ${seed} (${withEdits ? "with edits" : "no edits"}): ${message}`, {
              cause: error,
            });
          }
        }
      }
    },
    count !== undefined ? 120_000 : 30_000,
  );
});
