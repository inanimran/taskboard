import { tasks as tasksTable } from "@taskboard/database/schema";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  completeTask,
  createBoard,
  createComment,
  createLabel,
  createProperty,
  createTask,
  fireDueReminders,
  getTask,
  listActivity,
  listOpenQuestions,
  listSubtasks,
  moveTask,
  reopenTask,
  ServiceError,
  setTaskLabels,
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

describe("completion and recurrence", () => {
  it("cascades completion to open descendants", async () => {
    const ctx = await createTestCtx({ actor: "alice" });
    const board = await createBoard(ctx, { name: "Work" });
    const parent = await createTask(ctx, { boardId: board.id, title: "Parent" });
    const openChild = await createTask(ctx, { boardId: board.id, title: "Open", parentTaskId: parent.id });
    const doneChild = await createTask(ctx, {
      boardId: board.id,
      title: "Already done",
      parentTaskId: parent.id,
      status: "done",
    });
    const at = "2026-11-01T12:00:00.000Z";
    const result = await completeTask(ctx, parent.id, { at });

    expect(result.completedIds).toEqual([parent.id, openChild.id]);
    expect(result.spawned).toBeNull();
    const completed = must(await getTask(ctx, parent.id));
    expect(completed.status).toBe("done");
    expect(completed.completedAt).toBe(at);
    expect((await getTask(ctx, openChild.id))?.status).toBe("done");
    expect((await getTask(ctx, doneChild.id))?.status).toBe("done");
    expect((await completeTask(ctx, parent.id)).completedIds).toEqual([]);
  });

  it("reopens questions answered by a completion when that completion is undone", async () => {
    const ctx = await createTestCtx({ actor: "alex", now: () => new Date("2026-11-01T10:00:00.000Z") });
    const agent = { ...ctx, actor: "token:helper" };
    const board = await createBoard(ctx, { name: "Question undo" });
    const task = await createTask(ctx, { boardId: board.id, title: "Task" });
    const question = await createComment(agent, task.id, "Which option?", { needsAnswer: true });
    await completeTask(ctx, task.id);
    expect(await listOpenQuestions(ctx, [task.id])).toEqual([]);

    await reopenTask(ctx, task.id, undefined, { undoCompletion: true });
    expect((await listOpenQuestions(ctx, [task.id])).map((comment) => comment.id)).toEqual([question.id]);
  });

  it("spawns a recurring task's next occurrence exactly once and copies subtasks open", async () => {
    const ctx = await createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    const board = await createBoard(ctx, { name: "Recurring" });
    const label = await createLabel(ctx, board.id, { name: "Home" });
    const area = await createProperty(ctx, board.id, { name: "Area", type: "text" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Water plants",
      dueAt: "2026-11-01",
      recurrence: "daily",
      priority: "high",
      properties: { Area: "Garden" },
    });
    await setTaskLabels(ctx, task.id, [label.id]);
    const sub = await createTask(ctx, {
      boardId: board.id,
      title: "Fill can",
      parentTaskId: task.id,
      dueAt: "2026-11-01",
      properties: { Area: "Shed" },
    });
    await completeTask(ctx, sub.id);

    const first = await completeTask(ctx, task.id);
    expect(first.spawned).not.toBeNull();
    const spawned = must(first.spawned);
    expect(spawned.dueAt).toBe("2026-11-02");
    expect(spawned.status).toBe("open");
    expect(spawned.priority).toBe("high");
    expect(spawned.recurrence).toBe("daily");
    expect(spawned.labels.map((l) => l.name)).toEqual(["Home"]);
    expect(spawned.properties).toEqual({ [area.id]: "Garden" });
    expect((await getTask(ctx, task.id))?.nextTaskId).toBe(spawned.id);
    const copiedSub = must((await listSubtasks(ctx, spawned.id))[0]);
    expect(copiedSub.title).toBe("Fill can");
    expect(copiedSub.status).toBe("open");
    expect(copiedSub.dueAt).toBe("2026-11-02");
    expect(copiedSub.properties).toEqual({ [area.id]: "Shed" });

    const again = await completeTask(ctx, task.id);
    expect(again.spawned).toBeNull();
    expect(again.completedIds).toEqual([]);

    // Reopening without undo keeps the live occurrence, so completing again does not duplicate it.
    await reopenTask(ctx, task.id);
    const third = await completeTask(ctx, task.id);
    expect(third.spawned).toBeNull();
    expect((await getTask(ctx, task.id))?.nextTaskId).toBe(spawned.id);
  });

  it("gives spawned root and subtasks reminder state like newly created tasks", async () => {
    const now = new Date("2026-11-01T10:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now });
    const board = await createBoard(ctx, { name: "Recurring reminders" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Daily",
      dueAt: "2026-11-01T10:00:00.000Z",
      recurrence: "daily",
      remindOffset: 1500,
    });
    const pastSub = await createTask(ctx, {
      boardId: board.id,
      title: "Past reminder",
      parentTaskId: task.id,
      dueAt: "2026-11-01T10:00:00.000Z",
      remindOffset: 1500,
    });
    const futureSub = await createTask(ctx, {
      boardId: board.id,
      title: "Future reminder",
      parentTaskId: task.id,
      dueAt: "2026-11-01T10:00:00.000Z",
      remindOffset: 0,
    });

    const spawned = must((await completeTask(ctx, task.id)).spawned);
    expect(spawned.remindedAt).toBe(now.toISOString());
    expect(spawned.reminderSeenAt).toBe(now.toISOString());
    const copied = await listSubtasks(ctx, spawned.id);
    const copiedPast = must(copied.find((sub) => sub.title === "Past reminder"));
    const copiedFuture = must(copied.find((sub) => sub.title === "Future reminder"));
    expect(copiedPast.id).not.toBe(pastSub.id);
    expect(copiedPast.remindedAt).toBe(now.toISOString());
    expect(copiedPast.reminderSeenAt).toBe(now.toISOString());
    expect(copiedFuture.id).not.toBe(futureSub.id);
    expect(copiedFuture.remindedAt).toBeNull();
    expect(copiedFuture.reminderSeenAt).toBeNull();
    expect(await fireDueReminders(ctx, now)).toEqual([]);
  });

  it("keeps mentions on the next occurrence and its subtasks", async () => {
    const ctx = await createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    const board = await createBoard(ctx, { name: "Repeat mentions", key: "RPT" });
    const target = await createTask(ctx, { boardId: board.id, title: "Target" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Repeat",
      notes: "See @RPT-1",
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    const sub = await createTask(ctx, {
      boardId: board.id,
      title: "Sub",
      parentTaskId: task.id,
      notes: "Also @RPT-1",
    });
    expect(sub.mentions?.map((item) => item.id)).toEqual([target.id]);

    const result = await completeTask(ctx, task.id);
    const spawned = must(result.spawned);
    const copiedSub = must((await listSubtasks(ctx, spawned.id))[0]);
    expect(spawned.mentions?.map((item) => item.id)).toEqual([target.id]);
    expect(copiedSub.mentions?.map((item) => item.id)).toEqual([target.id]);
    expect(
      (await listActivity(ctx, { taskId: target.id, limit: 50 })).filter(
        (entry) => entry.action === "task.mentioned",
      ),
    ).toHaveLength(2);
  });

  it("undoes an untouched spawned occurrence on reopen and refuses once it was edited", async () => {
    const ctx = await createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    const board = await createBoard(ctx, { name: "Undo spawn" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Daily",
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    const first = await completeTask(ctx, task.id);
    const spawnedId = must(first.spawned).id;

    const reopened = await reopenTask(ctx, task.id, undefined, { undoCompletion: true });
    expect(reopened.map((t) => t.id)).toEqual([task.id]);
    expect((await getTask(ctx, task.id))?.status).toBe("open");
    expect((await getTask(ctx, task.id))?.nextTaskId).toBeNull();
    expect(await getTask(ctx, spawnedId)).toBeNull();

    // Its trashed occurrence does not block a fresh spawn.
    const second = await completeTask(ctx, task.id);
    expect(second.spawned).not.toBeNull();
    expect(must(second.spawned).id).not.toBe(spawnedId);

    // Editing the spawned occurrence makes the undo refuse with a conflict.
    await updateTask(ctx, must(second.spawned).id, { title: "Edited occurrence" });
    await expectError(
      async () => await reopenTask(ctx, task.id, undefined, { undoCompletion: true }),
      "conflict",
    );
    expect((await getTask(ctx, task.id))?.status).toBe("done");
    expect((await getTask(ctx, must(second.spawned).id))?.title).toBe("Edited occurrence");
  });

  it("undoes both occurrences spawned by completing a parent with two repeating subtasks", async () => {
    const ctx = await createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    const board = await createBoard(ctx, { name: "Repeating subtasks" });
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

    const result = await completeTask(ctx, parent.id);
    expect(result.spawnedOccurrences).toHaveLength(2);
    const occurrenceA = must(await getTask(ctx, first.id)).nextTaskId;
    const occurrenceB = must(await getTask(ctx, second.id)).nextTaskId;
    expect(occurrenceA).toBeTruthy();
    expect(occurrenceB).toBeTruthy();

    await reopenTask(ctx, parent.id, result.completedIds, { undoCompletion: true });
    expect((await getTask(ctx, parent.id))?.status).toBe("open");
    expect((await getTask(ctx, first.id))?.status).toBe("open");
    expect((await getTask(ctx, second.id))?.status).toBe("open");
    expect((await getTask(ctx, first.id))?.nextTaskId).toBeNull();
    expect((await getTask(ctx, second.id))?.nextTaskId).toBeNull();
    expect(await getTask(ctx, occurrenceA as string)).toBeNull();
    expect(await getTask(ctx, occurrenceB as string)).toBeNull();
  });

  it("refuses undo completion for edits under a spawned occurrence or a move with its parent", async () => {
    for (const kind of ["copied subtask edited", "moved board with its parent"] as const) {
      const ctx = await createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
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
      const result = await completeTask(ctx, source.id);
      const occurrenceId = must(result.spawned).id;
      const copied = must((await listSubtasks(ctx, occurrenceId))[0]);
      if (kind === "copied subtask edited") {
        await updateTask(ctx, copied.id, { title: "Edited copy" });
      } else {
        await moveTask(ctx, parent.id, { boardId: beta.id });
      }
      await expectError(
        async () => await reopenTask(ctx, source.id, result.completedIds, { undoCompletion: true }),
        "conflict",
      );
      expect((await getTask(ctx, source.id))?.status, kind).toBe("done");
      expect((await getTask(ctx, source.id))?.nextTaskId, kind).toBe(occurrenceId);
      expect(await getTask(ctx, occurrenceId), kind).toMatchObject({ title: "Daily" });
      expect(await getTask(ctx, copied.id), kind).not.toBeNull();
      if (kind === "copied subtask edited") {
        expect((await getTask(ctx, copied.id))?.title, kind).toBe("Edited copy");
      } else {
        expect((await getTask(ctx, occurrenceId))?.boardId, kind).toBe(beta.id);
      }
    }
  });

  it("refuses undo once a spawned occurrence was completed", async () => {
    const ctx = await createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    const board = await createBoard(ctx, { name: "Completed spawn" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Daily",
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    const spawnedId = must((await completeTask(ctx, task.id)).spawned).id;
    await completeTask(ctx, spawnedId);

    await expectError(
      async () => await reopenTask(ctx, task.id, undefined, { undoCompletion: true }),
      "conflict",
    );
    expect((await getTask(ctx, task.id))?.status).toBe("done");
    expect((await getTask(ctx, spawnedId))?.status).toBe("done");
  });

  it("validates completeTask at and stores its normalised ISO instant", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Complete at" });
    const task = await createTask(ctx, { boardId: board.id, title: "Task" });

    await expectError(async () => await completeTask(ctx, task.id, { at: "not-a-date" }), "invalid");
    await expectError(
      async () => await completeTask(ctx, task.id, { at: "0000-01-01T00:00:00Z" }),
      "invalid",
    );
    expect((await getTask(ctx, task.id))?.status).toBe("open");

    await completeTask(ctx, task.id, { at: "2026-11-01T12:00:00+02:00" });
    expect((await getTask(ctx, task.id))?.completedAt).toBe("2026-11-01T10:00:00.000Z");
  });

  it("orders cascaded completions by creation time and id", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Completion order" });
    const root = await createTask(ctx, { boardId: board.id, title: "Root" });
    const a = await createTask(ctx, { boardId: board.id, title: "A", parentTaskId: root.id });
    const b = await createTask(ctx, { boardId: board.id, title: "B", parentTaskId: root.id });
    const c = await createTask(ctx, { boardId: board.id, title: "C", parentTaskId: root.id });
    await ctx.ws
      .update(tasksTable)
      .set({ createdAt: "2026-01-01T00:00:03.000Z" })
      .where(eq(tasksTable.id, a.id));
    await ctx.ws
      .update(tasksTable)
      .set({ createdAt: "2026-01-01T00:00:01.000Z" })
      .where(eq(tasksTable.id, b.id));
    await ctx.ws
      .update(tasksTable)
      .set({ createdAt: "2026-01-01T00:00:02.000Z" })
      .where(eq(tasksTable.id, c.id));
    const result = await completeTask(ctx, root.id);
    expect(result.completedIds).toEqual([root.id, b.id, c.id, a.id]);
  });
});
