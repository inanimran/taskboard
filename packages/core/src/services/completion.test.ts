import { describe, expect, it } from "vitest";
import {
  completeTask,
  createBoard,
  createComment,
  createLabel,
  createProperty,
  createTask,
  createTestCtx,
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

describe("completion and recurrence", () => {
  it("cascades completion to open descendants", () => {
    const ctx = createTestCtx({ actor: "alice" });
    const board = createBoard(ctx, { name: "Work" });
    const parent = createTask(ctx, { boardId: board.id, title: "Parent" });
    const openChild = createTask(ctx, { boardId: board.id, title: "Open", parentTaskId: parent.id });
    const doneChild = createTask(ctx, {
      boardId: board.id,
      title: "Already done",
      parentTaskId: parent.id,
      status: "done",
    });
    const at = "2026-11-01T12:00:00.000Z";
    const result = completeTask(ctx, parent.id, { at });

    expect(result.completedIds).toEqual([parent.id, openChild.id]);
    expect(result.spawned).toBeNull();
    const completed = must(getTask(ctx, parent.id));
    expect(completed.status).toBe("done");
    expect(completed.completedAt).toBe(at);
    expect(getTask(ctx, openChild.id)?.status).toBe("done");
    expect(getTask(ctx, doneChild.id)?.status).toBe("done");
    expect(completeTask(ctx, parent.id).completedIds).toEqual([]);
  });

  it("reopens questions answered by a completion when that completion is undone", () => {
    const ctx = createTestCtx({ actor: "alex", now: () => new Date("2026-11-01T10:00:00.000Z") });
    const agent = { ...ctx, actor: "token:helper" };
    const board = createBoard(ctx, { name: "Question undo" });
    const task = createTask(ctx, { boardId: board.id, title: "Task" });
    const question = createComment(agent, task.id, "Which option?", { needsAnswer: true });
    completeTask(ctx, task.id);
    expect(listOpenQuestions(ctx, [task.id])).toEqual([]);

    reopenTask(ctx, task.id, undefined, { undoCompletion: true });
    expect(listOpenQuestions(ctx, [task.id]).map((comment) => comment.id)).toEqual([question.id]);
  });

  it("spawns a recurring task's next occurrence exactly once and copies subtasks open", () => {
    const ctx = createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    const board = createBoard(ctx, { name: "Recurring" });
    const label = createLabel(ctx, board.id, { name: "Home" });
    const area = createProperty(ctx, board.id, { name: "Area", type: "text" });
    const task = createTask(ctx, {
      boardId: board.id,
      title: "Water plants",
      dueAt: "2026-11-01",
      recurrence: "daily",
      priority: "high",
      properties: { Area: "Garden" },
    });
    setTaskLabels(ctx, task.id, [label.id]);
    const sub = createTask(ctx, {
      boardId: board.id,
      title: "Fill can",
      parentTaskId: task.id,
      dueAt: "2026-11-01",
      properties: { Area: "Shed" },
    });
    completeTask(ctx, sub.id);

    const first = completeTask(ctx, task.id);
    expect(first.spawned).not.toBeNull();
    const spawned = must(first.spawned);
    expect(spawned.dueAt).toBe("2026-11-02");
    expect(spawned.status).toBe("open");
    expect(spawned.priority).toBe("high");
    expect(spawned.recurrence).toBe("daily");
    expect(spawned.labels.map((l) => l.name)).toEqual(["Home"]);
    expect(spawned.properties).toEqual({ [area.id]: "Garden" });
    expect(getTask(ctx, task.id)?.nextTaskId).toBe(spawned.id);
    const copiedSub = must(listSubtasks(ctx, spawned.id)[0]);
    expect(copiedSub.title).toBe("Fill can");
    expect(copiedSub.status).toBe("open");
    expect(copiedSub.dueAt).toBe("2026-11-02");
    expect(copiedSub.properties).toEqual({ [area.id]: "Shed" });

    const again = completeTask(ctx, task.id);
    expect(again.spawned).toBeNull();
    expect(again.completedIds).toEqual([]);

    // Reopening without undo keeps the live occurrence, so completing again does not duplicate it.
    reopenTask(ctx, task.id);
    const third = completeTask(ctx, task.id);
    expect(third.spawned).toBeNull();
    expect(getTask(ctx, task.id)?.nextTaskId).toBe(spawned.id);
  });

  it("keeps mentions on the next occurrence and its subtasks", () => {
    const ctx = createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    const board = createBoard(ctx, { name: "Repeat mentions", key: "RPT" });
    const target = createTask(ctx, { boardId: board.id, title: "Target" });
    const task = createTask(ctx, {
      boardId: board.id,
      title: "Repeat",
      notes: "See @RPT-1",
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    const sub = createTask(ctx, {
      boardId: board.id,
      title: "Sub",
      parentTaskId: task.id,
      notes: "Also @RPT-1",
    });
    expect(sub.mentions?.map((item) => item.id)).toEqual([target.id]);

    const result = completeTask(ctx, task.id);
    const spawned = must(result.spawned);
    const copiedSub = must(listSubtasks(ctx, spawned.id)[0]);
    expect(spawned.mentions?.map((item) => item.id)).toEqual([target.id]);
    expect(copiedSub.mentions?.map((item) => item.id)).toEqual([target.id]);
    expect(
      listActivity(ctx, { taskId: target.id, limit: 50 }).filter(
        (entry) => entry.action === "task.mentioned",
      ),
    ).toHaveLength(2);
  });

  it("undoes an untouched spawned occurrence on reopen and refuses once it was edited", () => {
    const ctx = createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    const board = createBoard(ctx, { name: "Undo spawn" });
    const task = createTask(ctx, {
      boardId: board.id,
      title: "Daily",
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    const first = completeTask(ctx, task.id);
    const spawnedId = must(first.spawned).id;

    const reopened = reopenTask(ctx, task.id, undefined, { undoCompletion: true });
    expect(reopened.map((t) => t.id)).toEqual([task.id]);
    expect(getTask(ctx, task.id)?.status).toBe("open");
    expect(getTask(ctx, task.id)?.nextTaskId).toBeNull();
    expect(getTask(ctx, spawnedId)).toBeNull();

    // Its trashed occurrence does not block a fresh spawn.
    const second = completeTask(ctx, task.id);
    expect(second.spawned).not.toBeNull();
    expect(must(second.spawned).id).not.toBe(spawnedId);

    // Editing the spawned occurrence makes the undo refuse with a conflict.
    updateTask(ctx, must(second.spawned).id, { title: "Edited occurrence" });
    expectError(() => reopenTask(ctx, task.id, undefined, { undoCompletion: true }), "conflict");
    expect(getTask(ctx, task.id)?.status).toBe("done");
    expect(getTask(ctx, must(second.spawned).id)?.title).toBe("Edited occurrence");
  });

  it("undoes both occurrences spawned by completing a parent with two repeating subtasks", () => {
    const ctx = createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    const board = createBoard(ctx, { name: "Repeating subtasks" });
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

    const result = completeTask(ctx, parent.id);
    expect(result.spawnedOccurrences).toHaveLength(2);
    const occurrenceA = must(getTask(ctx, first.id)).nextTaskId;
    const occurrenceB = must(getTask(ctx, second.id)).nextTaskId;
    expect(occurrenceA).toBeTruthy();
    expect(occurrenceB).toBeTruthy();

    reopenTask(ctx, parent.id, result.completedIds, { undoCompletion: true });
    expect(getTask(ctx, parent.id)?.status).toBe("open");
    expect(getTask(ctx, first.id)?.status).toBe("open");
    expect(getTask(ctx, second.id)?.status).toBe("open");
    expect(getTask(ctx, first.id)?.nextTaskId).toBeNull();
    expect(getTask(ctx, second.id)?.nextTaskId).toBeNull();
    expect(getTask(ctx, occurrenceA as string)).toBeNull();
    expect(getTask(ctx, occurrenceB as string)).toBeNull();
  });

  it("refuses undo completion for edits under a spawned occurrence or a move with its parent", () => {
    for (const kind of ["copied subtask edited", "moved board with its parent"] as const) {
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
      const result = completeTask(ctx, source.id);
      const occurrenceId = must(result.spawned).id;
      const copied = must(listSubtasks(ctx, occurrenceId)[0]);
      if (kind === "copied subtask edited") {
        updateTask(ctx, copied.id, { title: "Edited copy" });
      } else {
        moveTask(ctx, parent.id, { boardId: beta.id });
      }
      expectError(
        () => reopenTask(ctx, source.id, result.completedIds, { undoCompletion: true }),
        "conflict",
      );
      expect(getTask(ctx, source.id)?.status, kind).toBe("done");
      expect(getTask(ctx, source.id)?.nextTaskId, kind).toBe(occurrenceId);
      expect(getTask(ctx, occurrenceId), kind).toMatchObject({ title: "Daily" });
      expect(getTask(ctx, copied.id), kind).not.toBeNull();
      if (kind === "copied subtask edited") {
        expect(getTask(ctx, copied.id)?.title, kind).toBe("Edited copy");
      } else {
        expect(getTask(ctx, occurrenceId)?.boardId, kind).toBe(beta.id);
      }
    }
  });

  it("refuses undo once a spawned occurrence was completed", () => {
    const ctx = createTestCtx({ now: () => new Date("2026-11-01T10:00:00.000Z") });
    const board = createBoard(ctx, { name: "Completed spawn" });
    const task = createTask(ctx, {
      boardId: board.id,
      title: "Daily",
      dueAt: "2026-11-01",
      recurrence: "daily",
    });
    const spawnedId = must(completeTask(ctx, task.id).spawned).id;
    completeTask(ctx, spawnedId);

    expectError(() => reopenTask(ctx, task.id, undefined, { undoCompletion: true }), "conflict");
    expect(getTask(ctx, task.id)?.status).toBe("done");
    expect(getTask(ctx, spawnedId)?.status).toBe("done");
  });

  it("validates completeTask at and stores its normalised ISO instant", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Complete at" });
    const task = createTask(ctx, { boardId: board.id, title: "Task" });

    expectError(() => completeTask(ctx, task.id, { at: "not-a-date" }), "invalid");
    expect(getTask(ctx, task.id)?.status).toBe("open");

    completeTask(ctx, task.id, { at: "2026-11-01T12:00:00+02:00" });
    expect(getTask(ctx, task.id)?.completedAt).toBe("2026-11-01T10:00:00.000Z");
  });
});
