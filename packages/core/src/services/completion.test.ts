import {
  taskActivity,
  taskLabels,
  taskPropertyValues,
  tasks as tasksTable,
} from "@taskboard/database/schema";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { ChangeEvent, Ctx } from "../ctx";
import {
  activityUnseenCounts,
  bulkUpdateTasks,
  calendarTasks,
  completeTask,
  createBoard,
  createComment,
  createLabel,
  createProperty,
  createTask,
  deleteTask,
  fireDueReminders,
  getActivityFeed,
  getTask,
  homeTaskGroups,
  listActivity,
  listBoards,
  listMentionedIn,
  listOpenQuestions,
  listSubtasks,
  listTasks,
  listTrash,
  moveTask,
  purgeTrash,
  reopenTask,
  ServiceError,
  setTaskLabels,
  undoBatch,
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

    // The one taken back does not block a fresh one.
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

  it("takes an untouched occurrence back as if it had never been made", async () => {
    const events: ChangeEvent[] = [];
    const ctx = await createTestCtx({
      now: () => new Date("2026-11-01T10:00:00.000Z"),
      onChange: (event) => events.push(event),
    });
    const agent = { ...ctx, actor: "token:helper", role: null };
    const board = await createBoard(ctx, { name: "Vanish" });
    const label = await createLabel(ctx, board.id, { name: "Home" });
    const area = await createProperty(ctx, board.id, { name: "Area", type: "text" });
    const other = await createTask(ctx, { boardId: board.id, title: "Mentioned" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Water plants",
      notes: `See @${other.identifier}`,
      dueAt: "2026-11-01",
      recurrence: "daily",
      labelIds: [label.id],
      properties: { [area.id]: "Garden" },
    });
    const step = await createTask(ctx, { title: "Fill the can", parentTaskId: task.id });
    await createTask(ctx, { title: "Find the can", parentTaskId: step.id });
    const everything = async () => ({
      tasks: (await listTasks(ctx, { status: "all" })).tasks.map((item) => item.id).sort(),
      found: (await listTasks(ctx, { q: "can" })).tasks.length,
      boards: (await listBoards(ctx)).map((item) => [item.id, item.openCount]),
      home: (await homeTaskGroups(ctx)).counts,
      calendar: (await calendarTasks(ctx, "2026-10-25", "2026-11-30")).map((item) => item.id),
      mentions: (await listMentionedIn(ctx, other.id)).length,
      trash: (await listTrash(ctx)).total,
      unseen: await activityUnseenCounts(ctx),
    });
    const before = await everything();

    const { spawned } = await completeTask(agent, task.id);
    const occurrence = must(spawned);
    const copy = must((await listSubtasks(ctx, occurrence.id))[0]);
    const gone = [occurrence.id, copy.id, must((await listSubtasks(ctx, copy.id))[0]).id];
    events.length = 0;
    await reopenTask(agent, task.id, [task.id, step.id], { undoCompletion: true });

    for (const id of gone) {
      expect(await getTask(ctx, id)).toBeNull();
      // Open pages take a task away when they hear this.
      expect(events).toContainEqual(expect.objectContaining({ entity: "task", id, action: "deleted" }));
    }
    for (const table of [taskLabels, taskPropertyValues, taskActivity]) {
      const rows = await ctx.ws.select({ taskId: table.taskId }).from(table);
      expect(rows.filter((row) => gone.includes(row.taskId ?? ""))).toEqual([]);
    }
    expect(await ctx.ws.select().from(tasksTable)).toHaveLength(4);
    const feed = await getActivityFeed(ctx);
    expect(JSON.stringify(feed)).not.toMatch(new RegExp(gone.join("|")));
    const actions = feed.entries.flatMap((entry) => entry.events).map((event) => event.action);
    expect(actions).toEqual(expect.arrayContaining(["task.completed", "task.reopened"]));
    expect(actions).not.toContain("task.spawned");
    expect(actions).not.toContain("task.deleted");
    await reopenTask(ctx, (await listSubtasks(ctx, step.id))[0]?.id ?? "");
    const { unseen: _, ...rest } = await everything();
    expect(rest).toEqual((({ unseen: _, ...rest }) => rest)(before));

    const again = must((await completeTask(ctx, task.id)).spawned);
    expect(gone).not.toContain(again.id);
    expect(again.number).toBeGreaterThan(occurrence.number);
    expect(await listSubtasks(ctx, again.id)).toHaveLength(1);
  });

  /** A repeating task with a subtask, just completed, and another task beside it. */
  async function completed(opts: { bulk: boolean }) {
    let now = new Date("2026-11-01T10:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now });
    const board = await createBoard(ctx, { name: "Repeats" });
    const other = await createTask(ctx, { boardId: board.id, title: "Other" });
    const due = { dueAt: "2026-11-01", recurrence: "daily" };
    const task = await createTask(ctx, { boardId: board.id, title: "Daily", ...due });
    await createTask(ctx, { title: "Step", parentTaskId: task.id });
    const complete = async () => {
      const { batchId } = opts.bulk
        ? await bulkUpdateTasks(ctx, [task.id], { complete: true })
        : { batchId: (await completeTask(ctx, task.id)) && null };
      return async () =>
        opts.bulk
          ? await undoBatch(ctx, must(batchId))
          : await reopenTask(ctx, task.id, undefined, { undoCompletion: true });
    };
    const later = (days: number) => {
      now = new Date(now.getTime() + days * 86_400_000);
    };
    const nextId = async () => (await getTask(ctx, task.id))?.nextTaskId ?? null;
    return { ctx, board, other, task, complete, later, nextId };
  }
  type Completed = Awaited<ReturnType<typeof completed>>;

  it.each<[string, (w: Completed, occurrenceId: string, stepId: string) => Promise<unknown>]>([
    [
      "waited for it",
      async ({ ctx, other }, id) => {
        await updateTask(ctx, other.id, { dependsOn: [id] });
        await updateTask(ctx, other.id, { dependsOn: [] });
      },
    ],
    [
      "waited for its subtask",
      async ({ ctx, other }, _, stepId) => {
        await bulkUpdateTasks(ctx, [other.id], { addDependsOn: [stepId] });
        await updateTask(ctx, other.id, { dependsOn: [] });
      },
    ],
    [
      "was below it",
      async ({ ctx, other, board }, id) => {
        await moveTask(ctx, other.id, { parentTaskId: id });
        await moveTask(ctx, other.id, { parentTaskId: null, boardId: board.id });
      },
    ],
    [
      "was below it and went to another board",
      async ({ ctx, other }, id) => {
        const elsewhere = await createBoard(ctx, { name: "Elsewhere" });
        await moveTask(ctx, other.id, { parentTaskId: id });
        await moveTask(ctx, other.id, { parentTaskId: null, boardId: elsewhere.id });
      },
    ],
  ])("keeps an occurrence when another task %s for a while", async (_, touch) => {
    for (const bulk of [false, true]) {
      const world = await completed({ bulk });
      const { ctx, task, other, complete, later, nextId } = world;
      const undo = await complete();
      const id = must(await nextId());
      const step = must((await listSubtasks(ctx, id))[0]);
      later(bulk ? 40 : 0);
      await touch(world, id, step.id);
      expect(await listSubtasks(ctx, id)).toHaveLength(1);
      if (bulk) expect(await undo()).toMatchObject({ skipped: ["nextTaskId"] });
      else await expectError(undo, "conflict");
      expect(await nextId()).toBe(id);
      expect((await getTask(ctx, id))?.title).toBe("Daily");
      expect((await getTask(ctx, task.id))?.status).toBe(bulk ? "open" : "done");
      const history = JSON.stringify(await listActivity(ctx, { taskId: other.id, limit: 10 }));
      expect(history).toMatch(new RegExp(`${id}|${step.id}`));
    }
  });

  const leave = (ctx: Ctx, id: string, boardId: string) => moveTask(ctx, id, { parentTaskId: null, boardId });
  it.each<[string, (ctx: Ctx, copies: [step: string, detail: string], boardId: string) => Promise<unknown>]>([
    ["went to another board", (ctx, [step], boardId) => leave(ctx, step, boardId)],
    ["was a level down", (ctx, [, detail], boardId) => leave(ctx, detail, boardId)],
    [
      "went with another, one after the other",
      async (ctx, [step, detail], boardId) => {
        await leave(ctx, detail, boardId);
        await leave(ctx, step, boardId);
      },
    ],
    [
      "was deleted after that",
      async (ctx, [step], boardId) => {
        await leave(ctx, step, boardId);
        await deleteTask(ctx, step);
      },
    ],
    [
      "is gone for good",
      async (ctx, [step], boardId) => {
        await leave(ctx, step, boardId);
        await deleteTask(ctx, step);
        const later = new Date(ctx.now().getTime() + 40 * 86_400_000);
        expect(await purgeTrash({ ...ctx, now: () => later })).toBeGreaterThan(0);
      },
    ],
  ])("keeps an occurrence when a copied subtask left it and %s", async (_, change) => {
    for (const bulk of [false, true]) {
      const { ctx, task, complete, nextId } = await completed({ bulk });
      const elsewhere = await createBoard(ctx, { name: "Elsewhere" });
      const original = must((await listSubtasks(ctx, task.id))[0]);
      await createTask(ctx, { title: "Detail", parentTaskId: original.id });
      const undo = await complete();
      const id = must(await nextId());
      const step = must((await listSubtasks(ctx, id))[0]);
      const detail = must((await listSubtasks(ctx, step.id))[0]);
      await change(ctx, [step.id, detail.id], elsewhere.id);
      if (bulk) expect(await undo()).toMatchObject({ skipped: ["nextTaskId"] });
      else await expectError(undo, "conflict");
      expect(await nextId()).toBe(id);
      expect(await getTask(ctx, id)).toMatchObject({ title: "Daily", status: "open" });
    }
  });

  it("leaves an occurrence alone that does not say how many subtasks it came with", async () => {
    const { ctx, task, complete, nextId } = await completed({ bulk: false });
    const undo = await complete();
    const id = must(await nextId());
    // Like one made before this was written down.
    await ctx.ws
      .update(taskActivity)
      .set({ details: { from: task.id, dueAt: "2026-11-02" } })
      .where(and(eq(taskActivity.taskId, id), eq(taskActivity.action, "task.spawned")));
    await expectError(undo, "conflict");
    expect(await getTask(ctx, id)).not.toBeNull();
  });

  it.each([false, true])("takes one back that no other task had to do with (bulk: %s)", async (bulk) => {
    const { ctx, board, other, complete, nextId } = await completed({ bulk });
    const undo = await complete();
    const id = must(await nextId());
    const third = await createTask(ctx, { boardId: board.id, title: "Third" });
    await updateTask(ctx, other.id, { dependsOn: [third.id] });
    await updateTask(ctx, other.id, { dependsOn: [] });
    await moveTask(ctx, other.id, { parentTaskId: third.id });
    await undo();
    expect(await getTask(ctx, id)).toBeNull();
    expect(await nextId()).toBeNull();
  });

  it.each([false, true])("leaves the occurrence of an earlier completion alone (bulk: %s)", async (bulk) => {
    const { ctx, task, complete, later, nextId } = await completed({ bulk });
    const undoFirst = await complete();
    const id = must(await nextId());
    await reopenTask(ctx, task.id);
    later(19);
    const undoSecond = await complete();
    expect(await nextId()).toBe(id);
    await undoSecond();
    expect((await getTask(ctx, task.id))?.status).toBe("open");
    expect(await nextId()).toBe(id);
    expect(await listSubtasks(ctx, id)).toHaveLength(1);

    // Whether somebody changed it since makes no difference: it is not what is undone.
    await updateTask(ctx, id, { title: "Changed" });
    const undoThird = await complete();
    await undoThird();
    expect((await getTask(ctx, task.id))?.status).toBe("open");
    expect((await getTask(ctx, id))?.title).toBe("Changed");
    // And completing it once more makes no second one while that is there.
    await complete();
    expect(await nextId()).toBe(id);
    if (bulk) expect(await undoFirst()).toMatchObject({ skipped: expect.arrayContaining(["nextTaskId"]) });
  });

  it("does not mistake a completion at the very same moment for the one of a batch", async () => {
    const { ctx, task, complete, nextId } = await completed({ bulk: true });
    const undo = await complete();
    const id = must(await nextId());
    await reopenTask(ctx, task.id);
    await completeTask(ctx, task.id);
    expect(await undo()).toMatchObject({ skipped: ["nextTaskId"] });
    expect(await nextId()).toBe(id);
    expect(await getTask(ctx, id)).not.toBeNull();
  });

  it("takes back a new occurrence after the one before it was deleted", async () => {
    const { ctx, task, complete, nextId } = await completed({ bulk: false });
    await complete();
    const first = must(await nextId());
    await deleteTask(ctx, first);
    await reopenTask(ctx, task.id);
    const undo = await complete();
    const second = must(await nextId());
    expect(second).not.toBe(first);
    await undo();
    expect(await getTask(ctx, second)).toBeNull();
    // What somebody deleted themselves stays in the trash.
    expect((await listTrash(ctx)).items.map((item) => item.id)).toEqual([first]);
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
