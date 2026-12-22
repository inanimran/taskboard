import { describe, expect, it } from "vitest";
import {
  bulkUpdateTasks,
  completeTask,
  confirmReminders,
  createBoard,
  createTask,
  createTestCtx,
  fireDueReminders,
  getTask,
  homeTaskGroups,
  undoBatch,
  updateTask,
} from "../index";

const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
};

describe("reminders", () => {
  it("fires due reminders atomically and never fires twice", () => {
    const ctx = createTestCtx({
      tz: "Asia/Karachi",
      now: () => new Date("2026-10-17T03:59:00.000Z"),
    });
    const board = createBoard(ctx, { name: "Reminders" });
    const allDay = createTask(ctx, {
      boardId: board.id,
      title: "All day",
      dueAt: "2026-10-17",
      remindOffset: 0,
    });
    const timed = createTask(ctx, {
      boardId: board.id,
      title: "Timed",
      dueAt: "2026-10-17T10:00:00.000Z",
      remindOffset: 15,
    });
    const future = createTask(ctx, {
      boardId: board.id,
      title: "Future",
      dueAt: "2026-10-18",
      remindOffset: 0,
    });

    // 03:59Z is 08:59 in Karachi, one minute before the all-day 09:00 reminder.
    expect(fireDueReminders(ctx, new Date("2026-10-17T03:59:00.000Z"))).toEqual([]);
    const dueAt = new Date("2026-10-17T04:00:00.000Z");
    const first = fireDueReminders(ctx, dueAt);
    expect(first.map((t) => t.id)).toEqual([allDay.id]);
    expect(first[0]?.remindedAt).toBe(dueAt.toISOString());
    expect(fireDueReminders(ctx, dueAt)).toEqual([]);

    const timedDue = new Date("2026-10-17T09:45:00.000Z");
    expect(fireDueReminders(ctx, timedDue).map((t) => t.id)).toEqual([timed.id]);
    expect(fireDueReminders(ctx, new Date("2026-10-18T04:00:00.000Z")).map((t) => t.id)).toEqual([future.id]);
    // Already-fired reminders stay fired.
    expect(getTask(ctx, allDay.id)?.remindedAt).toBe(dueAt.toISOString());
    expect(fireDueReminders(ctx, timedDue)).toEqual([]);
  });

  it("fires a reminder once after a long gap where the server was off", () => {
    const ctx = createTestCtx({
      tz: "UTC",
      now: () => new Date("2026-10-10T09:00:00.000Z"),
    });
    const board = createBoard(ctx, { name: "Gap" });
    const task = createTask(ctx, {
      boardId: board.id,
      title: "Missed while off",
      dueAt: "2026-10-10T10:00:00.000Z",
      remindOffset: 0,
    });

    const afterGap = new Date("2026-10-15T12:00:00.000Z");
    expect(fireDueReminders(ctx, afterGap).map((t) => t.id)).toEqual([task.id]);
    expect(fireDueReminders(ctx, afterGap)).toEqual([]);
    expect(fireDueReminders(ctx, new Date("2026-10-16T12:00:00.000Z"))).toEqual([]);
    expect(getTask(ctx, task.id)?.remindedAt).toBe(afterGap.toISOString());
  });

  it("clears remindedAt only when the reminder time changes", () => {
    const ctx = createTestCtx({
      tz: "UTC",
      now: () => new Date("2026-10-17T09:00:00.000Z"),
    });
    const board = createBoard(ctx, { name: "Snooze" });
    const task = createTask(ctx, {
      boardId: board.id,
      title: "Task",
      dueAt: "2026-10-17T10:00:00.000Z",
      remindOffset: 0,
    });
    fireDueReminders(ctx, new Date("2026-10-17T10:00:00.000Z"));
    expect(getTask(ctx, task.id)?.remindedAt).not.toBeNull();

    // A title edit keeps the reminder stamp.
    updateTask(ctx, task.id, { title: "Renamed" });
    expect(getTask(ctx, task.id)?.remindedAt).not.toBeNull();

    // Moving the due time changes the reminder instant, so it becomes pending again.
    updateTask(ctx, task.id, { dueAt: "2026-10-17T11:00:00.000Z" });
    expect(getTask(ctx, task.id)?.remindedAt).toBeNull();

    fireDueReminders(ctx, new Date("2026-10-17T11:00:00.000Z"));
    expect(getTask(ctx, task.id)?.remindedAt).toBe("2026-10-17T11:00:00.000Z");
    updateTask(ctx, task.id, { dueAt: "2026-10-18T10:00:00.000Z" });
    expect(getTask(ctx, task.id)?.remindedAt).toBeNull();
    expect(getTask(ctx, task.id)?.dueAt).toBe("2026-10-18T10:00:00.000Z");
  });

  it("marks a past reminder fired and seen on create, update and bulk update", () => {
    const ctx = createTestCtx({
      tz: "UTC",
      now: () => new Date("2026-10-17T12:00:00.000Z"),
    });
    const board = createBoard(ctx, { name: "Past" });
    const created = createTask(ctx, {
      boardId: board.id,
      title: "Created in the past",
      dueAt: "2026-10-17T10:00:00.000Z",
      remindOffset: 0,
    });
    expect(created.remindedAt).toBe("2026-10-17T12:00:00.000Z");
    expect(created.reminderSeenAt).toBe("2026-10-17T12:00:00.000Z");
    expect(fireDueReminders(ctx, ctx.now())).toEqual([]);

    const updated = createTask(ctx, {
      boardId: board.id,
      title: "Moved into the past",
      dueAt: "2026-10-18T10:00:00.000Z",
      remindOffset: 0,
    });
    const patched = updateTask(ctx, updated.id, { dueAt: "2026-10-17T09:00:00.000Z" });
    expect(patched.remindedAt).toBe("2026-10-17T12:00:00.000Z");
    expect(patched.reminderSeenAt).toBe("2026-10-17T12:00:00.000Z");

    const bulk = createTask(ctx, {
      boardId: board.id,
      title: "Bulked into the past",
      dueAt: "2026-10-18T10:00:00.000Z",
      remindOffset: 0,
    });
    bulkUpdateTasks(ctx, [bulk.id], { dueAt: "2026-10-17T08:00:00.000Z" });
    expect(getTask(ctx, bulk.id)).toMatchObject({
      remindedAt: "2026-10-17T12:00:00.000Z",
      reminderSeenAt: "2026-10-17T12:00:00.000Z",
    });
    expect(fireDueReminders(ctx, ctx.now())).toEqual([]);
  });

  it("keeps confirmed and unconfirmed reminders as they were when a bulk edit is undone", () => {
    const now = new Date("2026-10-17T09:00:00.000Z");
    const ctx = createTestCtx({ tz: "UTC", now: () => now });
    const board = createBoard(ctx, { name: "Undo" });
    const make = (title: string) =>
      createTask(ctx, {
        boardId: board.id,
        title,
        dueAt: "2026-10-17T10:00:00.000Z",
        remindOffset: 0,
      });
    const confirmed = make("Confirmed");
    const unconfirmed = make("Unconfirmed");
    fireDueReminders(ctx, new Date("2026-10-17T10:00:00.000Z"));
    confirmReminders(ctx, [confirmed.id]);

    const batch = bulkUpdateTasks(ctx, [confirmed.id, unconfirmed.id], {
      dueAt: "2026-10-18T10:00:00.000Z",
    });
    expect(getTask(ctx, confirmed.id)?.remindedAt).toBeNull();
    expect(getTask(ctx, unconfirmed.id)?.remindedAt).toBeNull();
    expect(undoBatch(ctx, must(batch.batchId)).status).toBe("undone");

    const restoredConfirmed = must(getTask(ctx, confirmed.id));
    expect(restoredConfirmed.dueAt).toBe("2026-10-17T10:00:00.000Z");
    expect(restoredConfirmed.remindedAt).toBe("2026-10-17T10:00:00.000Z");
    expect(restoredConfirmed.reminderSeenAt).not.toBeNull();

    const restoredUnconfirmed = must(getTask(ctx, unconfirmed.id));
    expect(restoredUnconfirmed.remindedAt).toBe("2026-10-17T10:00:00.000Z");
    expect(restoredUnconfirmed.reminderSeenAt).toBeNull();
    expect(homeTaskGroups(ctx, now).reminders.map((t) => t.id)).toEqual([unconfirmed.id]);
    expect(fireDueReminders(ctx, new Date("2026-10-17T11:00:00.000Z"))).toEqual([]);
  });
});

describe("completion reminders", () => {
  it("keeps a spawned recurrence pending", () => {
    const ctx = createTestCtx({ tz: "UTC", now: () => new Date("2026-10-17T09:00:00.000Z") });
    const board = createBoard(ctx, { name: "Repeat" });
    const repeating = createTask(ctx, {
      boardId: board.id,
      title: "Repeat me",
      dueAt: "2026-10-17T10:00:00.000Z",
      remindOffset: 0,
      recurrence: "daily",
    });
    fireDueReminders(ctx, new Date("2026-10-17T10:00:00.000Z"));
    const result = completeTask(ctx, repeating.id, { at: "2026-10-17T10:00:00.000Z" });
    expect(result.spawned?.remindedAt).toBeNull();
    expect(result.spawned?.reminderSeenAt).toBeNull();
  });
});
