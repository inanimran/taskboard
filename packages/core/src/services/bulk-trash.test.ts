import {
  boardProperties as boardPropertiesTable,
  boardStages as boardStagesTable,
  boards as boardsTable,
  labels as labelsTable,
  taskActivity as taskActivityTable,
  taskDependencies as taskDependenciesTable,
  taskLabels as taskLabelsTable,
  taskPropertyValues as taskPropertyValuesTable,
  tasks as tasksTable,
} from "@taskboard/database/schema";
import { describe, expect, it } from "vitest";
import {
  type BulkPatch,
  bulkUpdateTasks,
  type ChangeEvent,
  completeTask,
  confirmReminders,
  createBoard,
  createComment,
  createLabel,
  createProperty,
  createTask,
  deleteBoard,
  deleteComment,
  deleteProperty,
  deleteStage,
  deleteTask,
  fireDueReminders,
  getTask,
  listActivity,
  listComments,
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
  undoBatch,
  updateProperty,
  updateTask,
} from "../index";
import { createTestCtx } from "../testing";

const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
};

async function expectError(fn: () => Promise<unknown>, code: string): Promise<void> {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ServiceError);
    expect((error as ServiceError).code).toBe(code);
    return;
  }
  throw new Error(`expected ServiceError ${code}`);
}

async function expectUndoRule(ctx: Awaited<ReturnType<typeof createTestCtx>>): Promise<void> {
  const boards = await ctx.ws.select().from(boardsTable);
  const boardById = new Map(boards.map((board) => [board.id, board]));
  const stages = await ctx.ws.select().from(boardStagesTable);
  const stageById = new Map(stages.map((stage) => [stage.id, stage]));
  const labels = await ctx.ws.select().from(labelsTable);
  const labelById = new Map(labels.map((label) => [label.id, label]));
  const properties = await ctx.ws.select().from(boardPropertiesTable);
  const propertyById = new Map(properties.map((property) => [property.id, property]));
  const tasks = await ctx.ws.select().from(tasksTable);
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  for (const task of tasks) {
    if (!task.deletedAt) {
      expect(boardById.get(task.boardId)?.deletedAt ?? null).toBeNull();
    }
    if (task.status === "open") expect(task.completedAt).toBeNull();
    else expect(task.completedAt).not.toBeNull();
    if (task.parentTaskId) {
      expect(taskById.get(task.parentTaskId)?.boardId).toBe(task.boardId);
    }
    if (task.stageId) {
      const stage = stageById.get(task.stageId);
      expect(stage?.boardId).toBe(task.boardId);
      if (!task.deletedAt) expect(stage?.deletedAt ?? null).toBeNull();
    }
  }
  for (const row of await ctx.ws.select().from(taskLabelsTable)) {
    expect(labelById.get(row.labelId)?.boardId).toBe(taskById.get(row.taskId)?.boardId);
  }
  for (const row of await ctx.ws.select().from(taskPropertyValuesTable)) {
    expect(propertyById.get(row.propertyId)?.boardId).toBe(taskById.get(row.taskId)?.boardId);
  }
  for (const row of await ctx.ws.select().from(taskDependenciesTable)) {
    expect(taskById.get(row.dependsOnId)?.boardId).toBe(taskById.get(row.taskId)?.boardId);
  }
}

describe("bulk updates and undo", () => {
  it("supports dry runs, records inverse ops, undoes fields and labels, and refuses a second undo", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Bulk" });
    const [backlog, doing] = board.stages;
    const label = await createLabel(ctx, board.id, { name: "Now" });
    const one = await createTask(ctx, { boardId: board.id, title: "One" });
    const two = await createTask(ctx, { boardId: board.id, title: "Two" });

    const dry = await bulkUpdateTasks(
      ctx,
      [one.id, two.id],
      { stageId: must(doing).id, priority: "high", addLabelIds: [label.id] },
      { dryRun: true },
    );
    expect(dry).toEqual({ batchId: null, dryRun: true, tasks: 2, subtasks: 0 });
    expect((await getTask(ctx, one.id))?.priority).toBe("none");

    const result = await bulkUpdateTasks(ctx, [one.id, two.id], {
      stageId: must(doing).id,
      priority: "high",
      addLabelIds: [label.id],
    });
    expect(result.batchId).toBeTruthy();
    expect(result.tasks).toBe(2);
    for (const id of [one.id, two.id]) {
      const task = must(await getTask(ctx, id));
      expect(task.stageId).toBe(must(doing).id);
      expect(task.priority).toBe("high");
      expect(task.labels.map((l) => l.name)).toEqual(["Now"]);
    }

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone).toEqual({ undone: true, tasks: 2, skipped: [], status: "undone" });
    for (const id of [one.id, two.id]) {
      const task = must(await getTask(ctx, id));
      expect(task.stageId).toBe(must(backlog).id);
      expect(task.priority).toBe("none");
      expect(task.labels).toEqual([]);
    }
    expect(await undoBatch(ctx, must(result.batchId))).toEqual({
      undone: false,
      tasks: 0,
      skipped: [],
      status: "already_undone",
    });
  });

  it("bulk moves a task across boards, records dropped labels, and restores labels on undo", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha" });
    const beta = await createBoard(ctx, { name: "Beta" });
    const oldLabel = await createLabel(ctx, alpha.id, { name: "Old" });
    const newLabel = await createLabel(ctx, beta.id, { name: "New" });
    const parent = await createTask(ctx, { boardId: alpha.id, title: "Parent" });
    const child = await createTask(ctx, { boardId: alpha.id, title: "Child", parentTaskId: parent.id });
    await setTaskLabels(ctx, parent.id, [oldLabel.id]);
    await setTaskLabels(ctx, child.id, [oldLabel.id]);

    const result = await bulkUpdateTasks(ctx, [parent.id], {
      boardId: beta.id,
      addLabelIds: [newLabel.id],
    });
    expect(await getTask(ctx, parent.id)).toMatchObject({ boardId: beta.id });
    expect(must(await getTask(ctx, parent.id)).labels.map((l) => l.id)).toEqual([newLabel.id]);
    expect((await getTask(ctx, child.id))?.boardId).toBe(beta.id);
    expect((await getTask(ctx, child.id))?.labels).toEqual([]);
    const movedActivity = (await listActivity(ctx, { taskId: parent.id, limit: 50 })).find(
      (entry) => entry.action === "task.moved",
    );
    expect(movedActivity?.details).toMatchObject({ droppedLabelIds: [oldLabel.id] });

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone.status).toBe("undone");
    expect((await getTask(ctx, parent.id))?.boardId).toBe(alpha.id);
    expect(must(await getTask(ctx, parent.id)).labels.map((l) => l.id)).toEqual([oldLabel.id]);
    expect((await getTask(ctx, child.id))?.boardId).toBe(alpha.id);
    expect(must(await getTask(ctx, child.id)).labels.map((l) => l.id)).toEqual([oldLabel.id]);
    await expectUndoRule(ctx);
  });

  it("restores card positions when a bulk stage move is undone", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Positions" });
    const [backlog, doing] = board.stages;
    await createTask(ctx, { boardId: board.id, title: "Already doing", stageId: must(doing).id });
    const one = await createTask(ctx, { boardId: board.id, title: "One" });
    const two = await createTask(ctx, { boardId: board.id, title: "Two" });
    const original = new Map([
      [one.id, must(await getTask(ctx, one.id)).position],
      [two.id, must(await getTask(ctx, two.id)).position],
    ]);

    const result = await bulkUpdateTasks(ctx, [one.id, two.id], { stageId: must(doing).id });
    expect(must(await getTask(ctx, one.id)).position).not.toBe(original.get(one.id));
    expect(must(await getTask(ctx, two.id)).position).not.toBe(original.get(two.id));

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone.status).toBe("undone");
    for (const id of [one.id, two.id]) {
      const task = must(await getTask(ctx, id));
      expect(task.stageId).toBe(must(backlog).id);
      expect(task.position).toBe(original.get(id));
    }
  });

  it("refuses bulk requests that mix complete, reopen or delete with other fields", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Mixed" });
    const task = await createTask(ctx, { boardId: board.id, title: "Task" });
    const patches: BulkPatch[] = [
      { complete: true, priority: "high" },
      { reopen: true, dueAt: "2026-11-02" },
      { delete: true, priority: "low" },
      { complete: true, reopen: true },
      { complete: true, delete: true },
      { reopen: true, delete: true },
    ];
    for (const patch of patches) {
      await expectError(async () => await bulkUpdateTasks(ctx, [task.id], patch), "invalid");
    }
    await expectError(
      async () =>
        await bulkUpdateTasks(ctx, [task.id], { complete: true, priority: "high" }, { dryRun: true }),
      "invalid",
    );
    expect(await getTask(ctx, task.id)).toMatchObject({ status: "open", priority: "none" });
  });

  it("undoes a bulk completion that spawned occurrences for repeating subtasks", async () => {
    const ctx = await createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    const board = await createBoard(ctx, { name: "Bulk spawn" });
    const parent = await createTask(ctx, { boardId: board.id, title: "Parent" });
    const first = await createTask(ctx, {
      boardId: board.id,
      title: "Step A",
      parentTaskId: parent.id,
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    const second = await createTask(ctx, {
      boardId: board.id,
      title: "Step B",
      parentTaskId: parent.id,
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    const result = await bulkUpdateTasks(ctx, [parent.id], { complete: true });
    const occurrenceA = must(await getTask(ctx, first.id)).nextTaskId;
    const occurrenceB = must(await getTask(ctx, second.id)).nextTaskId;
    expect(occurrenceA).toBeTruthy();
    expect(occurrenceB).toBeTruthy();

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone).toEqual({ undone: true, tasks: 3, skipped: [], status: "undone" });
    expect((await getTask(ctx, parent.id))?.status).toBe("open");
    expect((await getTask(ctx, first.id))?.status).toBe("open");
    expect((await getTask(ctx, second.id))?.status).toBe("open");
    expect((await getTask(ctx, first.id))?.nextTaskId).toBeNull();
    expect((await getTask(ctx, second.id))?.nextTaskId).toBeNull();
    expect(await getTask(ctx, occurrenceA as string)).toBeNull();
    expect(await getTask(ctx, occurrenceB as string)).toBeNull();
    expect((await listTasks(ctx, { boardId: board.id })).tasks.map((t) => t.title).sort()).toEqual([
      "Parent",
      "Step A",
      "Step B",
    ]);
  });

  it("keeps an untouched spawned occurrence when the task was reopened and completed again", async () => {
    let now = new Date("2026-11-01T10:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now });
    const board = await createBoard(ctx, { name: "Undo spawn completed again" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Daily",
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    const batch = await bulkUpdateTasks(ctx, [task.id], { complete: true });
    const occurrenceId = must(must(await getTask(ctx, task.id)).nextTaskId);

    now = new Date("2026-11-01T10:05:00.000Z");
    await reopenTask(ctx, task.id);
    now = new Date("2026-11-01T10:10:00.000Z");
    await completeTask(ctx, task.id);
    const completedAgainAt = must(await getTask(ctx, task.id)).completedAt;

    now = new Date("2026-11-01T10:15:00.000Z");
    const undone = await undoBatch(ctx, must(batch.batchId));
    expect(undone.status).toBe("partially_undone");
    expect(undone.skipped).toEqual(expect.arrayContaining(["nextTaskId", "status", "completedAt"]));
    expect(await getTask(ctx, task.id)).toMatchObject({
      status: "done",
      completedAt: completedAgainAt,
      nextTaskId: occurrenceId,
    });
    expect(await getTask(ctx, occurrenceId)).not.toBeNull();
    await expectUndoRule(ctx);
  });

  it("reopens only questions a bulk completion auto-answered on tasks it reopens", async () => {
    let now = new Date("2026-11-01T10:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now });
    const agent = { ...ctx, actor: "token:helper" };
    const board = await createBoard(ctx, { name: "Undo completion questions" });
    const keep = await createTask(ctx, { boardId: board.id, title: "Completed again" });
    const root = await createTask(ctx, { boardId: board.id, title: "Root" });
    const sub = await createTask(ctx, {
      boardId: board.id,
      title: "Sub",
      parentTaskId: root.id,
    });

    await createComment(agent, root.id, "Earlier question", { needsAnswer: true });
    now = new Date("2026-11-01T10:01:00.000Z");
    await createComment(ctx, root.id, "Earlier answer");
    await createComment(agent, root.id, "Bulk question", { needsAnswer: true });
    await createComment(agent, sub.id, "Sub question", { needsAnswer: true });
    await createComment(agent, keep.id, "Keep question", { needsAnswer: true });

    now = new Date("2026-11-01T10:05:00.000Z");
    const batch = await bulkUpdateTasks(ctx, [root.id, keep.id], { complete: true });
    const completedRoot = must(await getTask(ctx, root.id));
    const completedSub = must(await getTask(ctx, sub.id));
    expect(completedSub.completedAt).toBe(completedRoot.completedAt);
    const answeredAtOf = async (taskId: string, body: string) =>
      (await listComments(ctx, taskId)).find((comment) => comment.body === body)?.answeredAt ?? null;
    expect(await answeredAtOf(root.id, "Bulk question")).toBe(completedRoot.completedAt);
    expect(await answeredAtOf(sub.id, "Sub question")).toBe(completedSub.completedAt);
    expect(await answeredAtOf(keep.id, "Keep question")).toBe(completedRoot.completedAt);

    now = new Date("2026-11-01T10:06:00.000Z");
    await createComment(agent, root.id, "Later question", { needsAnswer: true });
    now = new Date("2026-11-01T10:07:00.000Z");
    await createComment(ctx, root.id, "Later answer");
    now = new Date("2026-11-01T10:08:00.000Z");
    await reopenTask(ctx, keep.id);
    now = new Date("2026-11-01T10:09:00.000Z");
    await completeTask(ctx, keep.id);

    now = new Date("2026-11-01T10:10:00.000Z");
    const undone = await undoBatch(ctx, must(batch.batchId));
    expect(undone.status).toBe("partially_undone");
    expect(await getTask(ctx, root.id)).toMatchObject({ status: "open", completedAt: null });
    expect(await getTask(ctx, sub.id)).toMatchObject({ status: "open", completedAt: null });
    expect(await getTask(ctx, keep.id)).toMatchObject({ status: "done" });
    expect(await answeredAtOf(root.id, "Earlier question")).toBe("2026-11-01T10:01:00.000Z");
    expect(await answeredAtOf(root.id, "Bulk question")).toBeNull();
    expect(await answeredAtOf(sub.id, "Sub question")).toBeNull();
    expect(await answeredAtOf(root.id, "Later question")).toBe("2026-11-01T10:07:00.000Z");
    expect(await answeredAtOf(keep.id, "Keep question")).toBe(completedRoot.completedAt);
  });

  it("keeps spawned occurrences that were edited or completed before a bulk undo", async () => {
    const ctx = await createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    const board = await createBoard(ctx, { name: "Bulk edited spawn" });
    const parent = await createTask(ctx, { boardId: board.id, title: "Parent" });
    const first = await createTask(ctx, {
      boardId: board.id,
      title: "Step A",
      parentTaskId: parent.id,
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    const second = await createTask(ctx, {
      boardId: board.id,
      title: "Step B",
      parentTaskId: parent.id,
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    const result = await bulkUpdateTasks(ctx, [parent.id], { complete: true });
    const occurrenceA = must(await getTask(ctx, first.id)).nextTaskId as string;
    const occurrenceB = must(await getTask(ctx, second.id)).nextTaskId as string;
    await updateTask(ctx, occurrenceA, { title: "Edited occurrence" });
    await completeTask(ctx, occurrenceB);

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone.status).toBe("partially_undone");
    expect(undone.skipped).toEqual(["nextTaskId", "nextTaskId"]);
    expect((await getTask(ctx, parent.id))?.status).toBe("open");
    expect((await getTask(ctx, first.id))?.status).toBe("open");
    expect((await getTask(ctx, second.id))?.status).toBe("open");
    expect((await getTask(ctx, occurrenceA))?.title).toBe("Edited occurrence");
    expect((await getTask(ctx, occurrenceB))?.status).toBe("done");
  });

  it("keeps edited spawned occurrences live on bulk undo and reports nextTaskId", async () => {
    const cases = [
      "subtask added",
      "existing task moved under occurrence",
      "copied subtask edited",
      "copied subtask commented on",
      "outside task depends on occurrence",
      "moved board with its parent",
    ] as const;
    const ctx = await createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    for (const kind of cases) {
      const alpha = await createBoard(ctx, { name: `Alpha ${kind}` });
      const beta = await createBoard(ctx, { name: `Beta ${kind}` });
      const parent = await createTask(ctx, { boardId: alpha.id, title: "Parent" });
      const source = await createTask(ctx, {
        boardId: alpha.id,
        title: "Daily",
        parentTaskId: parent.id,
        dueAt: "2026-11-01",
        recurrence: "daily",
      });
      await createTask(ctx, {
        boardId: alpha.id,
        title: "Step",
        parentTaskId: source.id,
        dueAt: "2026-11-01",
      });
      const result = await bulkUpdateTasks(ctx, [source.id], { complete: true });
      const occurrenceId = must(await getTask(ctx, source.id)).nextTaskId as string;
      const copied = must((await listSubtasks(ctx, occurrenceId))[0]);
      let editedTaskId = copied.id;
      let editedTaskTitle = copied.title ?? "";

      if (kind === "subtask added") {
        const added = await createTask(ctx, {
          boardId: alpha.id,
          title: "Added after spawn",
          parentTaskId: occurrenceId,
        });
        editedTaskId = added.id;
        editedTaskTitle = "Added after spawn";
      } else if (kind === "existing task moved under occurrence") {
        const existing = await createTask(ctx, { boardId: alpha.id, title: "Moved in" });
        await moveTask(ctx, existing.id, { parentTaskId: occurrenceId });
        editedTaskId = existing.id;
        editedTaskTitle = "Moved in";
      } else if (kind === "copied subtask edited") {
        editedTaskTitle = "Edited copy";
        await updateTask(ctx, copied.id, { title: editedTaskTitle });
      } else if (kind === "copied subtask commented on") {
        await createComment(ctx, copied.id, "A note on the copy");
      } else if (kind === "outside task depends on occurrence") {
        const outside = await createTask(ctx, { boardId: alpha.id, title: "Waiting outside" });
        await updateTask(ctx, outside.id, { addDependsOn: [occurrenceId] });
        editedTaskId = outside.id;
        editedTaskTitle = "Waiting outside";
      } else {
        await moveTask(ctx, parent.id, { boardId: beta.id });
      }

      const undone = await undoBatch(ctx, must(result.batchId));
      expect(undone.status, kind).toBe("partially_undone");
      expect(undone.skipped, kind).toEqual(["nextTaskId"]);
      expect((await getTask(ctx, source.id))?.status, kind).toBe("open");
      expect((await getTask(ctx, source.id))?.nextTaskId, kind).toBe(occurrenceId);
      expect(await getTask(ctx, occurrenceId), kind).toMatchObject({ title: "Daily" });
      expect(await getTask(ctx, copied.id), kind).toMatchObject({
        title: kind === "copied subtask edited" ? "Edited copy" : "Step",
      });
      expect(await getTask(ctx, editedTaskId, { includeTrashed: true }), kind).toMatchObject({
        title: editedTaskTitle,
      });
      expect(await getTask(ctx, editedTaskId), kind).not.toBeNull();
      if (kind === "existing task moved under occurrence") {
        expect((await getTask(ctx, editedTaskId))?.parentTaskId, kind).toBe(occurrenceId);
      } else if (kind === "copied subtask edited") {
        expect((await getTask(ctx, copied.id))?.title, kind).toBe("Edited copy");
      } else if (kind === "copied subtask commented on") {
        expect(
          (await listActivity(ctx, { taskId: copied.id, limit: 50 })).some(
            (entry) => entry.action === "task_comment.created",
          ),
          kind,
        ).toBe(true);
      } else if (kind === "outside task depends on occurrence") {
        expect(
          must(await getTask(ctx, editedTaskId)).dependsOn.map((item) => item.id),
          kind,
        ).toEqual([occurrenceId]);
      } else if (kind === "moved board with its parent") {
        expect((await getTask(ctx, parent.id))?.boardId, kind).toBe(beta.id);
        expect((await getTask(ctx, occurrenceId))?.boardId, kind).toBe(beta.id);
      }
    }

    const board = await createBoard(ctx, { name: "Untouched spawn" });
    const source = await createTask(ctx, {
      boardId: board.id,
      title: "Daily",
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    await createTask(ctx, {
      boardId: board.id,
      title: "Copied step",
      parentTaskId: source.id,
      dueAt: "2026-11-01",
    });
    const result = await bulkUpdateTasks(ctx, [source.id], { complete: true });
    const occurrenceId = must(await getTask(ctx, source.id)).nextTaskId as string;
    const copiedId = must((await listSubtasks(ctx, occurrenceId))[0]).id;
    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone).toEqual({ undone: true, tasks: 2, skipped: [], status: "undone" });
    expect((await getTask(ctx, source.id))?.nextTaskId).toBeNull();
    expect(await getTask(ctx, occurrenceId)).toBeNull();
    // Both are gone for good, and nothing in the history speaks of them.
    expect((await listTrash(ctx)).total).toBe(0);
    const rows = (await ctx.ws.select().from(tasksTable)).filter((row) => row.boardId === board.id);
    expect(rows.map((row) => row.title).sort()).toEqual(["Copied step", "Daily"]);
    const history = JSON.stringify(await listActivity(ctx, { boardId: board.id, limit: 100 }));
    for (const id of [occurrenceId, copiedId]) expect(history).not.toContain(id);

    const again = await completeTask(ctx, source.id);
    expect(must(again.spawned).id).not.toBe(occurrenceId);
    expect(await listSubtasks(ctx, must(again.spawned).id)).toHaveLength(1);
  });

  it("skips operations whose field changed since the batch and reports them", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Changed" });
    const task = await createTask(ctx, { boardId: board.id, title: "Task" });
    const result = await bulkUpdateTasks(ctx, [task.id], { priority: "high" });
    await updateTask(ctx, task.id, { priority: "low" });

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone.undone).toBe(true);
    expect(undone.status).toBe("partially_undone");
    expect(undone.skipped).toEqual(["priority"]);
    expect((await getTask(ctx, task.id))?.priority).toBe("low");
  });

  it("undoes status and completedAt together, leaving a task completed again alone", async () => {
    let now = new Date("2026-11-01T10:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now });
    const board = await createBoard(ctx, { name: "Undo completion" });
    const again = await createTask(ctx, { boardId: board.id, title: "Completed again" });
    const untouched = await createTask(ctx, { boardId: board.id, title: "Untouched" });

    now = new Date("2026-11-01T10:05:00.000Z");
    const batch = await bulkUpdateTasks(ctx, [again.id, untouched.id], { complete: true });
    expect(must(await getTask(ctx, again.id)).completedAt).toBe(now.toISOString());

    now = new Date("2026-11-01T10:10:00.000Z");
    await reopenTask(ctx, again.id);
    now = new Date("2026-11-01T10:15:00.000Z");
    await completeTask(ctx, again.id);
    const completedAgainAt = must(await getTask(ctx, again.id)).completedAt;
    expect(completedAgainAt).toBe(now.toISOString());

    now = new Date("2026-11-01T10:20:00.000Z");
    const undone = await undoBatch(ctx, must(batch.batchId));
    expect(undone.status).toBe("partially_undone");
    expect(undone.skipped).toEqual(expect.arrayContaining(["status", "completedAt"]));
    expect(await getTask(ctx, again.id)).toMatchObject({
      status: "done",
      completedAt: completedAgainAt,
    });
    expect(await getTask(ctx, untouched.id)).toMatchObject({
      status: "open",
      completedAt: null,
    });
    await expectUndoRule(ctx);
  });

  it("bulk deletes and restores through the trash batch", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Bulk delete" });
    const task = await createTask(ctx, { boardId: board.id, title: "Gone" });
    const result = await bulkUpdateTasks(ctx, [task.id], { delete: true });
    expect(await getTask(ctx, task.id)).toBeNull();
    expect((await listTrash(ctx)).items[0]).toMatchObject({ type: "task", id: task.id });

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone.status).toBe("undone");
    expect((await getTask(ctx, task.id))?.title).toBe("Gone");
    expect((await listTrash(ctx)).total).toBe(0);
  });

  it("undoes a board move with a subtask added after it moved", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha add" });
    const beta = await createBoard(ctx, { name: "Beta add" });
    const task = await createTask(ctx, { boardId: alpha.id, title: "Task" });
    const result = await bulkUpdateTasks(ctx, [task.id], { boardId: beta.id });
    const added = await createTask(ctx, {
      boardId: beta.id,
      title: "Added later",
      parentTaskId: task.id,
    });
    const addedOldIdentifier = must(await getTask(ctx, added.id)).identifier;
    const taskOldIdentifier = must(await getTask(ctx, task.id)).identifier;

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone.status).toBe("undone");
    expect(undone.skipped).toEqual([]);
    expect((await getTask(ctx, task.id))?.boardId).toBe(alpha.id);
    expect(await getTask(ctx, added.id)).toMatchObject({
      boardId: alpha.id,
      parentTaskId: task.id,
    });
    expect((await getTask(ctx, taskOldIdentifier))?.id).toBe(task.id);
    expect((await getTask(ctx, addedOldIdentifier))?.id).toBe(added.id);
    await expectUndoRule(ctx);
  });

  it("undoes a board move with a subtask in the trash", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha trash" });
    const beta = await createBoard(ctx, { name: "Beta trash" });
    const parent = await createTask(ctx, { boardId: alpha.id, title: "Parent" });
    const child = await createTask(ctx, {
      boardId: alpha.id,
      title: "Trashed child",
      parentTaskId: parent.id,
    });
    await deleteTask(ctx, child.id);
    const result = await bulkUpdateTasks(ctx, [parent.id], { boardId: beta.id });

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone.status).toBe("undone");
    expect(undone.skipped).toEqual([]);
    expect((await getTask(ctx, parent.id))?.boardId).toBe(alpha.id);
    await restoreTask(ctx, child.id);
    const restored = must(await getTask(ctx, child.id));
    expect(restored.boardId).toBe(alpha.id);
    expect(restored.parentTaskId).toBe(parent.id);
    expect(restored.identifier.startsWith(alpha.key)).toBe(true);
    await expectUndoRule(ctx);
  });

  it("skips undoing a board move for a task reparented under another board", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha parent" });
    const beta = await createBoard(ctx, { name: "Beta parent" });
    const betaParent = await createTask(ctx, { boardId: beta.id, title: "Beta parent task" });
    const task = await createTask(ctx, { boardId: alpha.id, title: "Moved then reparented" });
    const child = await createTask(ctx, {
      boardId: alpha.id,
      title: "Follows its parent",
      parentTaskId: task.id,
    });
    const result = await bulkUpdateTasks(ctx, [task.id], { boardId: beta.id });
    await moveTask(ctx, task.id, { parentTaskId: betaParent.id });

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone.status).toBe("partially_undone");
    expect(undone.skipped).toContain("boardId");
    expect(await getTask(ctx, task.id)).toMatchObject({
      boardId: beta.id,
      parentTaskId: betaParent.id,
    });
    expect(await getTask(ctx, child.id)).toMatchObject({
      boardId: beta.id,
      parentTaskId: task.id,
    });
    await expectUndoRule(ctx);
  });

  it("undoes a board move even when a source property or option was deleted since, restoring the rest", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha Undo" });
    const beta = await createBoard(ctx, { name: "Beta Undo" });
    const textProp = await createProperty(ctx, alpha.id, { name: "Summary", type: "text" });
    const tags = await createProperty(ctx, alpha.id, {
      name: "Tags",
      type: "multi_select",
      options: [{ name: "Alpha" }, { name: "Beta" }],
    });
    const [alphaOpt, betaOpt] = tags.options;
    if (!alphaOpt || !betaOpt) throw new Error("options missing");
    const task = await createTask(ctx, {
      boardId: alpha.id,
      title: "Moving",
      properties: { Summary: "keep? deleted", Tags: ["Alpha", "Beta"] },
    });

    const result = await bulkUpdateTasks(ctx, [task.id], { boardId: beta.id });
    await deleteProperty(ctx, textProp.id);
    await updateProperty(ctx, tags.id, { options: [{ id: betaOpt.id, name: "Beta" }] });

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone.undone).toBe(true);
    expect(undone.status).toBe("partially_undone");
    expect(undone.skipped).toContain("properties");
    const restored = must(await getTask(ctx, task.id));
    expect(restored.boardId).toBe(alpha.id);
    expect(restored.properties).toEqual({ [tags.id]: [betaOpt.id] });
    await expectUndoRule(ctx);
  });

  it("keeps matching properties by name/type and option name on a board move, drops the rest, and undo restores all values", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha Props" });
    const beta = await createBoard(ctx, { name: "Beta Props" });
    const alphaArea = await createProperty(ctx, alpha.id, {
      name: "Area",
      type: "select",
      options: [{ name: "Backend" }],
    });
    const betaArea = await createProperty(ctx, beta.id, {
      name: "Area",
      type: "select",
      options: [{ name: "Backend" }],
    });
    await createProperty(ctx, alpha.id, { name: "OnlyAlpha", type: "text" });
    await createProperty(ctx, alpha.id, { name: "Points", type: "number" });
    await createProperty(ctx, beta.id, { name: "Points", type: "text" });
    const alphaBackend = alphaArea.options[0];
    const betaBackend = betaArea.options[0];
    if (!alphaBackend || !betaBackend) throw new Error("options missing");
    const task = await createTask(ctx, {
      boardId: alpha.id,
      title: "Moving",
      properties: { Area: "Backend", OnlyAlpha: "drop me", Points: 4 },
    });
    const original = { ...task.properties };

    const result = await bulkUpdateTasks(ctx, [task.id], { boardId: beta.id });
    const moved = must(await getTask(ctx, task.id));
    expect(moved.boardId).toBe(beta.id);
    expect(moved.properties).toEqual({ [betaArea.id]: betaBackend.id });
    const movedEvent = (await listActivity(ctx, { taskId: task.id, limit: 50 })).find(
      (entry) => entry.action === "task.moved",
    );
    expect(JSON.stringify(movedEvent)).toContain('"OnlyAlpha":{"from":"drop me","to":null}');
    expect(JSON.stringify(movedEvent)).toContain('"Points":{"from":4,"to":null}');
    expect(movedEvent?.details).not.toMatchObject({
      changes: { properties: { Area: { from: "Backend", to: null } } },
    });

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone.status).toBe("undone");
    const restored = must(await getTask(ctx, task.id));
    expect(restored.boardId).toBe(alpha.id);
    expect(restored.properties).toEqual(original);
    await expectUndoRule(ctx);
  });

  it("skips restoring old-board properties when the task stayed on the other board as a subtask", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha property" });
    const beta = await createBoard(ctx, { name: "Beta property" });
    await createProperty(ctx, alpha.id, { name: "AlphaNote", type: "text" });
    const parent = await createTask(ctx, { boardId: beta.id, title: "Beta parent" });
    const task = await createTask(ctx, {
      boardId: alpha.id,
      title: "Moving",
      properties: { AlphaNote: "alpha" },
    });
    const result = await bulkUpdateTasks(ctx, [task.id], { boardId: beta.id });
    await moveTask(ctx, task.id, { parentTaskId: parent.id });

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone.skipped).toContain("properties");
    expect(await getTask(ctx, task.id)).toMatchObject({
      boardId: beta.id,
      parentTaskId: parent.id,
    });
    expect(must(await getTask(ctx, task.id)).properties).toEqual({});
    await expectUndoRule(ctx);
  });

  it("keeps tasks from different boards together when one became a subtask of the other", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha pair" });
    const beta = await createBoard(ctx, { name: "Beta pair" });
    const gamma = await createBoard(ctx, { name: "Gamma pair" });
    await createProperty(ctx, alpha.id, { name: "Note", type: "text" });
    await createProperty(ctx, beta.id, { name: "Note", type: "text" });
    await createProperty(ctx, gamma.id, { name: "Note", type: "text" });
    const first = await createTask(ctx, { boardId: alpha.id, title: "Alpha task" });
    const second = await createTask(ctx, {
      boardId: beta.id,
      title: "Beta task",
      properties: { Note: "beta" },
    });
    const result = await bulkUpdateTasks(ctx, [first.id, second.id], { boardId: gamma.id });
    await moveTask(ctx, second.id, { parentTaskId: first.id });

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone.skipped).toContain("boardId");
    expect(await getTask(ctx, first.id)).toMatchObject({ boardId: alpha.id, parentTaskId: null });
    expect(await getTask(ctx, second.id)).toMatchObject({
      boardId: alpha.id,
      parentTaskId: first.id,
    });
    await expectUndoRule(ctx);
  });

  it("falls back to the old board's first stage when the old stage was deleted before undo", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha stage" });
    const beta = await createBoard(ctx, { name: "Beta stage" });
    const [backlog, doing] = alpha.stages;
    const task = await createTask(ctx, {
      boardId: alpha.id,
      title: "Moving",
      stageId: must(doing).id,
    });
    const result = await bulkUpdateTasks(ctx, [task.id], { boardId: beta.id });
    await deleteStage(ctx, must(doing).id, { moveTo: must(backlog).id });

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone.skipped).toContain("stageId");
    expect(await getTask(ctx, task.id)).toMatchObject({
      boardId: alpha.id,
      stageId: must(backlog).id,
    });
    await expectUndoRule(ctx);
  });

  it("gives a detached child a live stage of the old board when undo moves it back", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha detached" });
    const beta = await createBoard(ctx, { name: "Beta detached" });
    const gamma = await createBoard(ctx, { name: "Gamma detached" });
    const alphaFirst = alpha.stages[0];
    const betaDoing = beta.stages[1];
    if (!alphaFirst || !betaDoing) throw new Error("stages missing");
    const parent = await createTask(ctx, { boardId: alpha.id, title: "Old parent" });
    const child = await createTask(ctx, { boardId: alpha.id, title: "Child", parentTaskId: parent.id });
    const result = await bulkUpdateTasks(ctx, [parent.id], { boardId: beta.id });
    await moveTask(ctx, child.id, {
      parentTaskId: null,
      boardId: beta.id,
      stageId: betaDoing.id,
    });
    await moveTask(ctx, parent.id, { boardId: gamma.id });

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone.skipped).toContain("stageId");
    expect(await getTask(ctx, child.id)).toMatchObject({
      boardId: alpha.id,
      parentTaskId: null,
      stageId: alphaFirst.id,
    });
    await expectUndoRule(ctx);
  });

  it("does not move a task back to a trashed old board", async () => {
    const ctx = await createTestCtx();
    const beta = await createBoard(ctx, { name: "Beta stays" });
    const alpha = await createBoard(ctx, { name: "Alpha gone" });
    await createProperty(ctx, alpha.id, { name: "AlphaNote", type: "text" });
    const betaLabel = await createLabel(ctx, beta.id, { name: "Beta label" });
    const task = await createTask(ctx, {
      boardId: alpha.id,
      title: "Moving",
      properties: { AlphaNote: "alpha" },
    });
    const result = await bulkUpdateTasks(ctx, [task.id], { boardId: beta.id });
    const moved = must(await getTask(ctx, task.id));
    await setTaskLabels(ctx, task.id, [betaLabel.id]);
    const betaStageId = moved.stageId;
    await deleteBoard(ctx, alpha.id);

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone.skipped).toContain("boardId");
    const after = must(await getTask(ctx, task.id));
    expect(after).toMatchObject({ boardId: beta.id, stageId: betaStageId });
    expect(after.labels.map((label) => label.id)).toEqual([betaLabel.id]);
    expect(after.properties).toEqual({});
    await expectUndoRule(ctx);
  });

  it("undoes a board move that also changes dependencies", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha deps" });
    const beta = await createBoard(ctx, { name: "Beta deps" });
    const depA = await createTask(ctx, { boardId: alpha.id, title: "Dep A" });
    const depB = await createTask(ctx, { boardId: beta.id, title: "Dep B" });
    const task = await createTask(ctx, {
      boardId: alpha.id,
      title: "Moving",
      dependsOn: [depA.id],
    });

    const result = await bulkUpdateTasks(ctx, [task.id], {
      boardId: beta.id,
      addDependsOn: [depB.id],
    });
    expect(must(await getTask(ctx, task.id)).boardId).toBe(beta.id);
    expect(
      (await ctx.ws.select().from(taskDependenciesTable))
        .filter((row) => row.taskId === task.id)
        .map((row) => row.dependsOnId),
    ).toEqual([depB.id]);

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone).toEqual({ undone: true, tasks: 1, skipped: [], status: "undone" });
    expect(must(await getTask(ctx, task.id)).boardId).toBe(alpha.id);
    expect(
      (await ctx.ws.select().from(taskDependenciesTable))
        .filter((row) => row.taskId === task.id)
        .map((row) => row.dependsOnId),
    ).toEqual([depA.id]);
    await expectUndoRule(ctx);
  });

  it("undoes a board and label change for a parent and child selected in either order", async () => {
    for (const childFirst of [false, true]) {
      const ctx = await createTestCtx();
      const alpha = await createBoard(ctx, { name: "Alpha labels" });
      const beta = await createBoard(ctx, { name: "Beta labels" });
      const oldLabel = await createLabel(ctx, alpha.id, { name: "Old" });
      const newLabel = await createLabel(ctx, beta.id, { name: "New" });
      const parent = await createTask(ctx, { boardId: alpha.id, title: "Parent" });
      const child = await createTask(ctx, {
        boardId: alpha.id,
        title: "Child",
        parentTaskId: parent.id,
      });
      await setTaskLabels(ctx, parent.id, [oldLabel.id]);
      await setTaskLabels(ctx, child.id, [oldLabel.id]);

      const ids = childFirst ? [child.id, parent.id] : [parent.id, child.id];
      const result = await bulkUpdateTasks(ctx, ids, {
        boardId: beta.id,
        addLabelIds: [newLabel.id],
      });
      for (const id of [parent.id, child.id]) {
        expect((await getTask(ctx, id))?.boardId).toBe(beta.id);
        expect(must(await getTask(ctx, id)).labels.map((label) => label.id)).toEqual([newLabel.id]);
      }

      const undone = await undoBatch(ctx, must(result.batchId));
      expect(undone).toEqual({ undone: true, tasks: 2, skipped: [], status: "undone" });
      for (const id of [parent.id, child.id]) {
        expect((await getTask(ctx, id))?.boardId).toBe(alpha.id);
        expect(must(await getTask(ctx, id)).labels.map((label) => label.id)).toEqual([oldLabel.id]);
      }
      await expectUndoRule(ctx);
    }
  });

  it("restores labels, properties and dependencies of a trashed descendant on a board move undo", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha trashed values" });
    const beta = await createBoard(ctx, { name: "Beta trashed values" });
    const label = await createLabel(ctx, alpha.id, { name: "Keep" });
    const note = await createProperty(ctx, alpha.id, { name: "Note", type: "text" });
    const dep = await createTask(ctx, { boardId: alpha.id, title: "Old dependency" });
    const parent = await createTask(ctx, { boardId: alpha.id, title: "Parent" });
    const child = await createTask(ctx, {
      boardId: alpha.id,
      title: "Trashed child",
      parentTaskId: parent.id,
      labelIds: [label.id],
      properties: { Note: "old value" },
      dependsOn: [dep.id],
    });
    await deleteTask(ctx, child.id);

    const result = await bulkUpdateTasks(ctx, [parent.id], { boardId: beta.id });
    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone).toEqual({ undone: true, tasks: 2, skipped: [], status: "undone" });
    await restoreTask(ctx, child.id);
    const restored = must(await getTask(ctx, child.id));
    expect(restored).toMatchObject({ boardId: alpha.id, parentTaskId: parent.id });
    expect(restored.labels.map((item) => item.id)).toEqual([label.id]);
    expect(restored.properties).toEqual({ [note.id]: "old value" });
    expect(restored.dependsOn.map((item) => item.id)).toEqual([dep.id]);
    await expectUndoRule(ctx);
  });

  it("restores a trashed task's dependency on a moved task", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha watcher" });
    const beta = await createBoard(ctx, { name: "Beta watcher" });
    const moved = await createTask(ctx, { boardId: alpha.id, title: "Moved" });
    const watcher = await createTask(ctx, {
      boardId: alpha.id,
      title: "Trashed watcher",
      dependsOn: [moved.id],
    });
    await deleteTask(ctx, watcher.id);

    const result = await bulkUpdateTasks(ctx, [moved.id], { boardId: beta.id });
    expect(
      (await ctx.ws.select().from(taskDependenciesTable)).filter((row) => row.taskId === watcher.id),
    ).toEqual([]);

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone).toEqual({ undone: true, tasks: 2, skipped: [], status: "undone" });
    await restoreTask(ctx, watcher.id);
    expect(must(await getTask(ctx, watcher.id)).dependsOn.map((item) => item.id)).toEqual([moved.id]);
    await expectUndoRule(ctx);
  });

  it("completes a parent and recurring child in either id order and restores exactly on undo", async () => {
    const run = async (childFirst: boolean) => {
      const ctx = await createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
      const board = await createBoard(ctx, { name: childFirst ? "Child first" : "Parent first" });
      const parent = await createTask(ctx, { boardId: board.id, title: "Parent" });
      const child = await createTask(ctx, {
        boardId: board.id,
        title: "Child",
        parentTaskId: parent.id,
        dueAt: "2026-11-01",
        recurrence: "daily",
      });
      const ids = childFirst ? [child.id, parent.id] : [parent.id, child.id];
      const result = await bulkUpdateTasks(ctx, ids, { complete: true });
      const live = (await listTasks(ctx, { boardId: board.id })).tasks;
      const childRow = must(await getTask(ctx, child.id));
      const occurrenceId = childRow.nextTaskId;
      expect(occurrenceId).toBeTruthy();
      expect(await getTask(ctx, parent.id)).toMatchObject({ status: "done", nextTaskId: null });
      expect(childRow.status).toBe("done");
      expect((await getTask(ctx, must(occurrenceId)))?.status).toBe("open");
      expect(live.map((task) => task.title).sort()).toEqual(["Child", "Child", "Parent"]);

      const undone = await undoBatch(ctx, must(result.batchId));
      expect(undone).toEqual({ undone: true, tasks: 2, skipped: [], status: "undone" });
      expect((await listTasks(ctx, { boardId: board.id })).tasks.map((task) => task.title).sort()).toEqual([
        "Child",
        "Parent",
      ]);
      expect(await getTask(ctx, parent.id)).toMatchObject({ status: "open", nextTaskId: null });
      expect(await getTask(ctx, child.id)).toMatchObject({ status: "open", nextTaskId: null });
      expect(await getTask(ctx, must(occurrenceId))).toBeNull();
      return {
        liveCount: live.length,
        parentStatus: "done",
        childStatus: childRow.status,
        undoneTasks: undone.tasks,
      };
    };
    expect(await run(true)).toEqual(await run(false));
  });

  it("restores reminder stamps from the values that hold after undoing due date and offset", async () => {
    const ctx = await createTestCtx({ now: () => new Date("2026-06-01T12:00:00.000Z"), tz: "UTC" });
    const board = await createBoard(ctx, { name: "Reminder undo" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Past without reminder",
      dueAt: "2026-05-01",
    });
    expect(task).toMatchObject({ remindedAt: null, reminderSeenAt: null, remindOffset: null });
    const result = await bulkUpdateTasks(ctx, [task.id], {
      dueAt: "2026-07-01",
      remindOffset: 0,
    });
    expect(await undoBatch(ctx, must(result.batchId))).toEqual({
      undone: true,
      tasks: 1,
      skipped: [],
      status: "undone",
    });
    expect(await getTask(ctx, task.id)).toMatchObject({
      dueAt: "2026-05-01",
      remindOffset: null,
      remindedAt: null,
      reminderSeenAt: null,
    });
  });

  it("does not restore reminder stamps from a bulk delete that was already restored by hand", async () => {
    let now = new Date("2026-06-01T09:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now, tz: "UTC" });
    const board = await createBoard(ctx, { name: "Deleted reminder" });
    const make = async (title: string) =>
      await createTask(ctx, {
        boardId: board.id,
        title,
        dueAt: "2026-06-01T10:00:00.000Z",
        remindOffset: 0,
      });
    const manuallyRestored = await make("Restored by hand");
    const undoneInPlace = await make("Undone in trash");
    now = new Date("2026-06-01T10:00:00.000Z");
    await fireDueReminders(ctx, now);
    const firedAt = now.toISOString();
    now = new Date("2026-06-01T12:00:00.000Z");
    const batch = await bulkUpdateTasks(ctx, [manuallyRestored.id, undoneInPlace.id], { delete: true });
    await restoreTask(ctx, manuallyRestored.id);
    expect((await getTask(ctx, manuallyRestored.id))?.reminderSeenAt).not.toBeNull();
    expect(await getTask(ctx, undoneInPlace.id)).toBeNull();

    const undone = await undoBatch(ctx, must(batch.batchId));
    expect(undone.status).toBe("partially_undone");
    expect((await getTask(ctx, manuallyRestored.id))?.reminderSeenAt).not.toBeNull();
    expect((await getTask(ctx, manuallyRestored.id))?.remindedAt).toBe(firedAt);
    const restored = must(await getTask(ctx, undoneInPlace.id));
    expect(restored.reminderSeenAt).toBeNull();
    expect(restored.remindedAt).toBe(firedAt);
  });

  it("restores whole-day and exact-time dues through bulk undo and trash restore", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Due kinds" });
    const task = await createTask(ctx, { boardId: board.id, title: "Due", dueAt: "2026-11-01" });

    const toTimed = await bulkUpdateTasks(ctx, [task.id], { dueAt: "2026-11-02T10:30:00.000Z" });
    expect(await getTask(ctx, task.id)).toMatchObject({
      dueAt: "2026-11-02T10:30:00.000Z",
      dueHasTime: true,
    });
    await undoBatch(ctx, must(toTimed.batchId));
    expect(await getTask(ctx, task.id)).toMatchObject({ dueAt: "2026-11-01", dueHasTime: false });
    // Restore the original day after checking the round trip from timed back to whole day.
    const timed = await updateTask(ctx, task.id, { dueAt: "2026-11-03T09:15:00.000Z" });
    expect(timed).toMatchObject({ dueAt: "2026-11-03T09:15:00.000Z", dueHasTime: true });
    const toDay = await bulkUpdateTasks(ctx, [task.id], { dueAt: "2026-11-04" });
    await undoBatch(ctx, must(toDay.batchId));
    expect(await getTask(ctx, task.id)).toMatchObject({
      dueAt: "2026-11-03T09:15:00.000Z",
      dueHasTime: true,
    });

    await deleteTask(ctx, task.id);
    await restoreTask(ctx, task.id);
    expect(await getTask(ctx, task.id)).toMatchObject({
      dueAt: "2026-11-03T09:15:00.000Z",
      dueHasTime: true,
    });
    await updateTask(ctx, task.id, { dueAt: "2026-11-05" });
    await deleteTask(ctx, task.id);
    await restoreTask(ctx, task.id);
    expect(await getTask(ctx, task.id)).toMatchObject({ dueAt: "2026-11-05", dueHasTime: false });

    await expectError(async () => await bulkUpdateTasks(ctx, [task.id], { dueAt: "0000-01-01" }), "invalid");
    const skippedBatch = await bulkUpdateTasks(ctx, [task.id], { dueAt: "2026-11-06T10:00:00.000Z" });
    await updateTask(ctx, task.id, { dueAt: "2026-11-07T10:00:00.000Z" });
    const skippedUndo = await undoBatch(ctx, must(skippedBatch.batchId));
    expect(skippedUndo.skipped).toEqual(["dueHasTime", "dueAt"]);
    expect(await getTask(ctx, task.id)).toMatchObject({
      dueAt: "2026-11-07T10:00:00.000Z",
      dueHasTime: true,
    });
  });

  it("restores and deletes trash batches in stable order", async () => {
    const events: ChangeEvent[] = [];
    const ctx = await createTestCtx({ onChange: (event) => events.push(event) });
    await createBoard(ctx, { name: "Keep" });
    const board = await createBoard(ctx, { name: "Order" });
    const tasks = [];
    for (const title of ["A", "B", "C", "D"]) {
      tasks.push(await createTask(ctx, { boardId: board.id, title }));
    }
    const comments = [];
    for (let i = 0; i < 3; i++) comments.push(await createComment(ctx, must(tasks[0]).id, `c${i}`));
    const taskIds = tasks.map((task) => task.id).sort();
    events.length = 0;
    await deleteBoard(ctx, board.id);
    expect(
      events
        .filter((event) => event.entity === "task" && event.action === "deleted")
        .map((event) => event.id),
    ).toEqual(taskIds);
    expect(
      events
        .filter((event) => event.entity === "comment" && event.action === "deleted")
        .map((event) => event.id),
    ).toEqual(comments.map((comment) => comment.id));
    events.length = 0;
    await restoreBoard(ctx, board.id);
    expect(
      events
        .filter((event) => event.entity === "task" && event.action === "restored")
        .map((event) => event.id),
    ).toEqual(taskIds);
    expect(
      events
        .filter((event) => event.entity === "comment" && event.action === "restored")
        .map((event) => event.id),
    ).toEqual(comments.map((comment) => comment.id));

    const parent = await createTask(ctx, { boardId: board.id, title: "Parent" });
    const children = [];
    for (const title of ["C1", "C2", "C3"]) {
      children.push(await createTask(ctx, { boardId: board.id, title, parentTaskId: parent.id }));
    }
    const childComment = await createComment(ctx, must(children[0]).id, "child note");
    events.length = 0;
    await deleteTask(ctx, parent.id);
    expect(
      events
        .filter((event) => event.entity === "task" && event.action === "deleted")
        .map((event) => event.id),
    ).toEqual([parent.id, ...children.map((child) => child.id)].sort());
    expect(
      events
        .filter((event) => event.entity === "comment" && event.action === "deleted")
        .map((event) => event.id),
    ).toEqual([childComment.id]);
  });

  it("reports a dependency added after a board move when undo removes it", async () => {
    const ctx = await createTestCtx();
    const alpha = await createBoard(ctx, { name: "Alpha dep undo" });
    const beta = await createBoard(ctx, { name: "Beta dep undo" });
    const moved = await createTask(ctx, { boardId: alpha.id, title: "Moved" });
    const result = await bulkUpdateTasks(ctx, [moved.id], { boardId: beta.id });
    const owner = await createTask(ctx, { boardId: beta.id, title: "Beta owner" });
    await updateTask(ctx, owner.id, { addDependsOn: [moved.id] });
    expect(must(await getTask(ctx, owner.id)).dependsOn.map((item) => item.id)).toEqual([moved.id]);

    const undone = await undoBatch(ctx, must(result.batchId));
    expect(undone.skipped).toEqual(["dependsOn"]);
    expect((await getTask(ctx, moved.id))?.boardId).toBe(alpha.id);
    expect(must(await getTask(ctx, owner.id)).dependsOn).toEqual([]);
    await expectUndoRule(ctx);
  });
});

describe("trash and stage deletion", () => {
  it("cascades a board delete to stages, tasks and comments, and restores", async () => {
    const ctx = await createTestCtx();
    const keep = await createBoard(ctx, { name: "Keep" });
    expect(keep.isDefault).toBe(true);
    const board = await createBoard(ctx, { name: "Cascade" });
    const task = await createTask(ctx, { boardId: board.id, title: "Task" });
    await createComment(ctx, task.id, "Note");

    expect(await deleteBoard(ctx, board.id)).toBe(true);
    expect((await listTrash(ctx)).items).toEqual([
      expect.objectContaining({ type: "board", id: board.id, label: "Cascade" }),
    ]);

    await restoreBoard(ctx, board.id);
    expect((await getTask(ctx, task.id))?.title).toBe("Task");
    expect(await listStages(ctx, board.id)).toHaveLength(3);
    expect((await listTrash(ctx)).total).toBe(0);
  });

  it("says where each item in the trash belongs, also when that is in the trash itself", async () => {
    const ctx = await createTestCtx({ actor: "alex" });
    await createBoard(ctx, { name: "Default" });
    const web = await createBoard(ctx, { name: "Website", key: "WEB" });
    const place = { identifier: null, taskTitle: null, boardName: null };
    const [stage] = web.stages;
    const task = await createTask(ctx, { boardId: web.id, title: "Fix login", stageId: web.stages[1]?.id });
    const child = await createTask(ctx, { title: "Step", parentTaskId: task.id });
    const comments = [];
    for (const [id, body] of [
      [task.id, "On a task"],
      [child.id, "On a subtask"],
    ] as const) {
      const comment = await createComment(ctx, id, body);
      await deleteComment(ctx, comment.id);
      comments.push(comment);
    }
    await deleteStage(ctx, must(stage).id);
    await deleteTask(ctx, child.id);
    const placesOf = async () =>
      Object.fromEntries(
        (await listTrash(ctx)).items.map(({ label, identifier, taskTitle, boardName }) => [
          label,
          { identifier, taskTitle, boardName },
        ]),
      );
    const expected = {
      [must(stage).name]: { ...place, boardName: "Website" },
      Step: { ...place, identifier: "WEB-2", boardName: "Website" },
      "On a task": { identifier: "WEB-1", taskTitle: "Fix login", boardName: "Website" },
      "On a subtask": { identifier: "WEB-2", taskTitle: "Step", boardName: "Website" },
    };
    expect(await placesOf()).toEqual(expected);

    await deleteTask(ctx, task.id);
    await deleteBoard(ctx, web.id);
    expect(await placesOf()).toEqual({
      ...expected,
      "Fix login": { ...place, identifier: "WEB-1", boardName: "Website" },
      Website: place,
    });
    // Looked up for the page that is asked for, whichever that is.
    const { items, total } = await listTrash(ctx, { type: "comment", limit: 1, offset: 1 });
    expect(total).toBe(2);
    expect(items).toMatchObject([{ boardName: "Website", taskTitle: expect.any(String) }]);
  });

  it("moves tasks when a stage is deleted and undo restores the column and cards", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Columns" });
    const [backlog, doing] = board.stages;
    const one = await createTask(ctx, { boardId: board.id, title: "One", stageId: must(doing).id });
    const two = await createTask(ctx, { boardId: board.id, title: "Two", stageId: must(doing).id });

    const result = await deleteStage(ctx, must(doing).id, { moveTo: must(backlog).id });
    expect(result).toMatchObject({ deleted: true, movedTasks: 2, movedTasksTo: must(backlog).id });
    expect((await listStages(ctx, board.id)).map((s) => s.name)).toEqual(["Backlog", "Done"]);
    expect((await getTask(ctx, one.id))?.stageId).toBe(must(backlog).id);

    const undone = await undoBatch(ctx, result.batchId);
    expect(undone.status).toBe("undone");
    expect((await listStages(ctx, board.id)).map((s) => s.name)).toEqual(["Backlog", "Doing", "Done"]);
    expect((await getTask(ctx, one.id))?.stageId).toBe(must(doing).id);
    expect((await getTask(ctx, two.id))?.stageId).toBe(must(doing).id);
  });

  it("hard-deletes expired batches and keeps purged board keys retired", async () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now });
    await createBoard(ctx, { name: "Default" });
    const board = await createBoard(ctx, { name: "Purg" });
    expect(board.key).toBe("PUR");
    const task = await createTask(ctx, { boardId: board.id, title: "Task" });
    await deleteBoard(ctx, board.id);
    expect((await listTrash(ctx)).total).toBe(1);
    expect(await purgeTrash(ctx, 30)).toBe(0);

    now = new Date("2026-02-15T00:00:00.000Z");
    const removed = await purgeTrash(ctx, 30);
    expect(removed).toBeGreaterThan(0);
    expect((await listTrash(ctx)).total).toBe(0);
    expect(await ctx.ws.select().from(tasksTable)).toHaveLength(0);

    const recreated = await createBoard(ctx, { name: "Purg" });
    expect(recreated.key).toBe("PUR2");
    expect(await getTask(ctx, task.id)).toBeNull();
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

async function stateSnapshot(
  ctx: Awaited<ReturnType<typeof createTestCtx>>,
  excludeTaskIds: Set<string> = new Set(),
): Promise<string> {
  const sortById = <T extends Record<string, unknown>>(rows: T[], keys: (keyof T)[]): T[] =>
    [...rows].sort((a, b) => {
      for (const key of keys) {
        const diff = String(a[key]).localeCompare(String(b[key]));
        if (diff) return diff;
      }
      return 0;
    });
  const tasks = sortById(
    (await ctx.ws.select().from(tasksTable))
      .filter((row) => !excludeTaskIds.has(row.id))
      .map(({ updatedAt: _updatedAt, ...row }) => row),
    ["id"],
  );
  const labels = sortById(
    (await ctx.ws.select().from(taskLabelsTable)).filter((row) => !excludeTaskIds.has(row.taskId)),
    ["taskId", "labelId"],
  );
  const values = sortById(
    (await ctx.ws.select().from(taskPropertyValuesTable)).filter((row) => !excludeTaskIds.has(row.taskId)),
    ["taskId", "propertyId"],
  );
  const dependencies = sortById(
    (await ctx.ws.select().from(taskDependenciesTable)).filter(
      (row) => !excludeTaskIds.has(row.taskId) && !excludeTaskIds.has(row.dependsOnId),
    ),
    ["taskId", "dependsOnId"],
  );
  return JSON.stringify({ tasks, labels, values, dependencies });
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
  "assigneeId",
  "assignee",
  "assignedAt",
  "assignedBy",
  "assignmentSeenAt",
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

async function runRandomSeed(seed: number, withEdits: boolean): Promise<void> {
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
  const ctx = await createTestCtx({ now: () => now, tz: "UTC" });
  const alpha = await createBoard(ctx, { name: "Alpha fuzz" });
  const beta = await createBoard(ctx, { name: "Beta fuzz" });
  const boardSetup = [];
  for (const [index, board] of [alpha, beta].entries()) {
    boardSetup.push({
      board,
      labels: [
        await createLabel(ctx, board.id, { name: "One" }),
        await createLabel(ctx, board.id, { name: "Two" }),
      ],
      note: await createProperty(ctx, board.id, { name: "Note", type: "text" }),
      points: await createProperty(ctx, board.id, { name: "Points", type: "number" }),
      tag: await createProperty(ctx, board.id, {
        name: "Tag",
        type: "select",
        options: [{ name: "Red" }, { name: "Blue" }],
      }),
      tags: await createProperty(ctx, board.id, {
        name: "Tags",
        type: "multi_select",
        options: [{ name: "A" }, { name: "B" }, { name: "C" }],
      }),
      when: await createProperty(ctx, board.id, { name: "When", type: "date" }),
      flag: await createProperty(ctx, board.id, { name: "Flag", type: "checkbox" }),
      link: await createProperty(ctx, board.id, { name: "Link", type: "url" }),
      only: index === 0 ? await createProperty(ctx, board.id, { name: "OnlyAlpha", type: "text" }) : null,
    });
  }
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
    const make = async (title: string, parentTaskId: string | null): Promise<Meta> => {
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
      const created = await createTask(ctx, {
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
    const rootA = await make("rootA", null);
    await make("rootB", null);
    const childA = await make("childA", rootA.id);
    await make("grandA", childA.id);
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
  await fireDueReminders(ctx, now);
  const depMap = new Map<string, Set<string>>();
  for (let i = 0; i < tasks.length; i++) {
    if (rng() >= 0.4) continue;
    const task = tasks[i] as Meta;
    const candidates = tasks
      .slice(0, i)
      .filter((other) => other.boardId === task.boardId && !isRelated(task.id, other.id));
    if (!candidates.length) continue;
    const dependency = pick(candidates);
    await updateTask(ctx, task.id, { addDependsOn: [dependency.id] });
    depMap.set(task.id, new Set([...(depMap.get(task.id) ?? []), dependency.id]));
  }
  const nonRootTasks = tasks.filter((task) => task.parentTaskId !== null);
  const trashCount = 1 + Math.floor(rng() * Math.min(3, nonRootTasks.length));
  for (const task of shuffle(nonRootTasks).slice(0, trashCount)) {
    if (await getTask(ctx, task.id)) await deleteTask(ctx, task.id);
  }

  const sourceSetup = pick(boardSetup);
  const otherSetup = boardSetup.find((setup) => setup.board.id !== sourceSetup.board.id) ?? sourceSetup;
  const liveRows = (await ctx.ws.select().from(tasksTable)).filter((row) => row.deletedAt === null);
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

  const before = withEdits ? "" : await stateSnapshot(ctx);
  const batch = await bulkUpdateTasks(ctx, selectedIds, patch);
  if (!batch.batchId) throw new Error("bulk update did not create a batch");
  const touchedTaskIds = new Set<string>();
  const createdEdges: Array<{ taskId: string; dependsOnId: string }> = [];
  if (withEdits) {
    const liveOccurrences = async () => {
      const live = (await ctx.ws.select().from(tasksTable)).filter((row) => row.deletedAt === null);
      const nextIds = new Set(live.flatMap((row) => (row.nextTaskId ? [row.nextTaskId] : [])));
      return live.filter((row) => nextIds.has(row.id));
    };
    const liveDescendants = async (rootId: string): Promise<string[]> => {
      const rows = await ctx.ws
        .select({ id: tasksTable.id, parentTaskId: tasksTable.parentTaskId })
        .from(tasksTable);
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
    const copiedSubtasks = async (occurrenceId: string): Promise<string[]> => {
      const descendants = new Set(await liveDescendants(occurrenceId));
      const live = new Set(
        (await ctx.ws.select({ id: tasksTable.id }).from(tasksTable))
          .filter((row) => descendants.has(row.id))
          .map((row) => row.id),
      );
      const copied = (
        await ctx.ws
          .select({ taskId: taskActivityTable.taskId, details: taskActivityTable.details })
          .from(taskActivityTable)
      )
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
      const rows = (await ctx.ws.select().from(tasksTable)).filter((row) => row.deletedAt === null);
      if (!rows.length) break;
      const kind = Math.floor(rng() * 12);
      if (kind === 0) {
        await updateTask(ctx, pick(rows).id, { priority: pick(["none", "low", "normal", "high"] as const) });
      } else if (kind === 1) {
        const dueAt = pick([
          "2026-05-20",
          "2026-05-28T09:00:00.000Z",
          "2026-07-10",
          "2026-07-12T08:15:00.000Z",
          null,
        ]);
        await updateTask(ctx, pick(rows).id, {
          dueAt,
          ...(dueAt && rng() < 0.4 ? { remindOffset: pick([0, 60, null]) } : {}),
        });
      } else if (kind === 2) {
        const row = pick(rows);
        const labelIds = (await ctx.ws.select().from(labelsTable))
          .filter((label) => label.boardId === row.boardId && rng() < 0.5)
          .map((label) => label.id);
        await setTaskLabels(ctx, row.id, labelIds);
      } else if (kind === 3) {
        const dependencyRows = (await ctx.ws.select().from(taskDependenciesTable)).filter((edge) =>
          rows.some((row) => row.id === edge.taskId),
        );
        if (dependencyRows.length && rng() < 0.7) {
          const edge = pick(dependencyRows);
          await updateTask(ctx, edge.taskId, { removeDependsOn: [edge.dependsOnId] });
        } else {
          const row = pick(rows);
          const currentDeps = new Map<string, string[]>();
          for (const edge of await ctx.ws.select().from(taskDependenciesTable)) {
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
          if (candidates.length) await updateTask(ctx, row.id, { addDependsOn: [pick(candidates).id] });
        }
      } else if (kind === 4) {
        const roots = rows.filter((row) => row.parentTaskId === null);
        if (roots.length) {
          const row = pick(roots);
          if (rng() < 0.5) {
            const other = row.boardId === alpha.id ? beta : alpha;
            await moveTask(ctx, row.id, { boardId: other.id });
          } else {
            const setup =
              row.boardId === alpha.id
                ? (boardSetup[0] as (typeof boardSetup)[number])
                : (boardSetup[1] as (typeof boardSetup)[number]);
            await moveTask(ctx, row.id, { stageId: pick(setup.board.stages).id });
          }
        }
      } else if (kind === 5) {
        await deleteTask(ctx, pick(rows).id);
      } else if (kind === 6) {
        const openRows = rows.filter((row) => row.status === "open");
        const doneRows = rows.filter((row) => row.status === "done");
        if (openRows.length && (rng() < 0.65 || !doneRows.length)) {
          await completeTask(ctx, pick(openRows).id);
        } else if (doneRows.length) {
          await reopenTask(ctx, pick(doneRows).id);
        }
      } else if (kind === 7) {
        const row = pick(rows);
        const properties = (await ctx.ws.select().from(boardPropertiesTable)).filter(
          (property) => property.boardId === row.boardId,
        );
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
          await updateTask(ctx, row.id, { properties: { [property.id]: value } });
        }
      } else if (kind === 8) {
        const pending = (await ctx.ws.select().from(tasksTable)).filter(
          (row) => row.deletedAt === null && row.remindedAt && !row.reminderSeenAt,
        );
        if (pending.length) await confirmReminders(ctx, [pick(pending).id]);
      } else if (kind === 9) {
        const occurrences = await liveOccurrences();
        if (occurrences.length) {
          const occurrence = pick(occurrences);
          const added = await createTask(ctx, {
            boardId: occurrence.boardId,
            title: `added subtask ${edit}`,
            parentTaskId: occurrence.id,
          });
          touchedTaskIds.add(occurrence.id);
          touchedTaskIds.add(added.id);
        }
      } else if (kind === 10) {
        const options: Array<{ occurrence: { id: string; boardId: string }; taskId: string }> = [];
        for (const occurrence of await liveOccurrences()) {
          for (const taskId of await copiedSubtasks(occurrence.id)) options.push({ occurrence, taskId });
        }
        if (options.length) {
          const chosen = pick(options);
          await updateTask(ctx, chosen.taskId, { title: `edited copy ${edit}` });
          touchedTaskIds.add(chosen.occurrence.id);
          touchedTaskIds.add(chosen.taskId);
        }
      } else {
        const occurrences = await liveOccurrences();
        if (occurrences.length) {
          const occurrence = pick(occurrences);
          const allRows = await ctx.ws.select().from(tasksTable);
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
          const dependencyRows = await ctx.ws.select().from(taskDependenciesTable);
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
            await updateTask(ctx, owner.id, { addDependsOn: [occurrence.id] });
            touchedTaskIds.add(occurrence.id);
            touchedTaskIds.add(owner.id);
            createdEdges.push({ taskId: owner.id, dependsOnId: occurrence.id });
          }
        }
      }
    }
  }
  const liveBeforeUndo = new Set(
    (await ctx.ws.select({ id: tasksTable.id, deletedAt: tasksTable.deletedAt }).from(tasksTable))
      .filter((row) => row.deletedAt === null)
      .map((row) => row.id),
  );
  const touchedBeforeUndo = [...touchedTaskIds].filter((id) => liveBeforeUndo.has(id));
  const dependencyRowsBeforeUndo = await ctx.ws.select().from(taskDependenciesTable);
  const edgesBeforeUndo = createdEdges.filter((edge) => {
    if (!liveBeforeUndo.has(edge.taskId) || !liveBeforeUndo.has(edge.dependsOnId)) return false;
    return dependencyRowsBeforeUndo.some(
      (row) => row.taskId === edge.taskId && row.dependsOnId === edge.dependsOnId,
    );
  });
  const undone = await undoBatch(ctx, batch.batchId);
  if (!undone.undone) throw new Error("undo did not run");
  const reportedNextTask = undone.skipped.includes("nextTaskId");
  for (const taskId of touchedBeforeUndo) {
    if (!(await getTask(ctx, taskId)) && !reportedNextTask) {
      throw new Error(`edited live task ${taskId} disappeared without a report`);
    }
  }
  for (const edge of edgesBeforeUndo) {
    const present = (await ctx.ws.select().from(taskDependenciesTable)).some(
      (row) => row.taskId === edge.taskId && row.dependsOnId === edge.dependsOnId,
    );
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
    await await expectUndoRule(ctx);
  } else {
    expect(undone.skipped).toEqual([]);
    expect(undone.status).toBe("undone");
    const actual = await stateSnapshot(ctx);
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
    async () => {
      const runs: Array<() => Promise<void>> = [];
      for (const seed of seeds) {
        for (const withEdits of [false, true]) {
          runs.push(async () => {
            try {
              await runRandomSeed(seed, withEdits);
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              throw new Error(`seed ${seed} (${withEdits ? "with edits" : "no edits"}): ${message}`, {
                cause: error,
              });
            }
          });
        }
      }
      const concurrency = Math.min(4, runs.length);
      let next = 0;
      const workers = Array.from({ length: concurrency }, async () => {
        while (next < runs.length) {
          const run = runs[next++];
          if (run) await run();
        }
      });
      await Promise.all(workers);
    },
    count !== undefined ? 120_000 : 90_000,
  );
});
