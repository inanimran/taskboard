import { tasks as tasksTable } from "@taskboard/database/schema";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  bulkUpdateTasks,
  confirmReminders,
  createBoard,
  createTask,
  fireDueReminders,
  getTask,
  homeTaskGroups,
  reminderStateAfterEdit,
  reminderStateFor,
  undoBatch,
  updateTask,
} from "../index";
import { createTestCtx, testDb } from "../testing";

const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
};

describe("reminders", () => {
  it("fires due reminders atomically and never fires twice", async () => {
    const ctx = await createTestCtx({
      tz: "Asia/Karachi",
      sharedTz: "Asia/Karachi",
      now: () => new Date("2026-10-17T03:59:00.000Z"),
    });
    const board = await createBoard(ctx, { name: "Reminders" });
    const allDay = await createTask(ctx, {
      boardId: board.id,
      title: "All day",
      dueAt: "2026-10-17",
      remindOffset: 0,
    });
    const timed = await createTask(ctx, {
      boardId: board.id,
      title: "Timed",
      dueAt: "2026-10-17T10:00:00.000Z",
      remindOffset: 15,
    });
    const future = await createTask(ctx, {
      boardId: board.id,
      title: "Future",
      dueAt: "2026-10-18",
      remindOffset: 0,
    });

    // 03:59Z is 08:59 in Karachi, one minute before the all-day 09:00 reminder.
    expect(await fireDueReminders(ctx, new Date("2026-10-17T03:59:00.000Z"))).toEqual([]);
    const dueAt = new Date("2026-10-17T04:00:00.000Z");
    const first = await fireDueReminders(ctx, dueAt);
    expect(first.map((item) => item.task.id)).toEqual([allDay.id]);
    expect(first[0]?.task.remindedAt).toBe(dueAt.toISOString());
    expect(await fireDueReminders(ctx, dueAt)).toEqual([]);

    const timedDue = new Date("2026-10-17T09:45:00.000Z");
    expect((await fireDueReminders(ctx, timedDue)).map((item) => item.task.id)).toEqual([timed.id]);
    expect(
      (await fireDueReminders(ctx, new Date("2026-10-18T04:00:00.000Z"))).map((item) => item.task.id),
    ).toEqual([future.id]);
    // Already-fired reminders stay fired.
    expect((await getTask(ctx, allDay.id))?.remindedAt).toBe(dueAt.toISOString());
    expect(await fireDueReminders(ctx, timedDue)).toEqual([]);
  });

  it("fires a reminder once after a long gap where the server was off", async () => {
    const ctx = await createTestCtx({
      tz: "UTC",
      now: () => new Date("2026-10-10T09:00:00.000Z"),
    });
    const board = await createBoard(ctx, { name: "Gap" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Missed while off",
      dueAt: "2026-10-10T10:00:00.000Z",
      remindOffset: 0,
    });

    const afterGap = new Date("2026-10-15T12:00:00.000Z");
    expect((await fireDueReminders(ctx, afterGap)).map((item) => item.task.id)).toEqual([task.id]);
    expect(await fireDueReminders(ctx, afterGap)).toEqual([]);
    expect(await fireDueReminders(ctx, new Date("2026-10-16T12:00:00.000Z"))).toEqual([]);
    expect((await getTask(ctx, task.id))?.remindedAt).toBe(afterGap.toISOString());
  });

  it("clears remindedAt only when the reminder time changes", async () => {
    const ctx = await createTestCtx({
      tz: "UTC",
      now: () => new Date("2026-10-17T09:00:00.000Z"),
    });
    const board = await createBoard(ctx, { name: "Snooze" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Task",
      dueAt: "2026-10-17T10:00:00.000Z",
      remindOffset: 0,
    });
    await fireDueReminders(ctx, new Date("2026-10-17T10:00:00.000Z"));
    expect((await getTask(ctx, task.id))?.remindedAt).not.toBeNull();

    // A title edit keeps the reminder stamp.
    await updateTask(ctx, task.id, { title: "Renamed" });
    expect((await getTask(ctx, task.id))?.remindedAt).not.toBeNull();

    // Moving the due time changes the reminder instant, so it becomes pending again.
    await updateTask(ctx, task.id, { dueAt: "2026-10-17T11:00:00.000Z" });
    expect((await getTask(ctx, task.id))?.remindedAt).toBeNull();

    await fireDueReminders(ctx, new Date("2026-10-17T11:00:00.000Z"));
    expect((await getTask(ctx, task.id))?.remindedAt).toBe("2026-10-17T11:00:00.000Z");
    await updateTask(ctx, task.id, { dueAt: "2026-10-18T10:00:00.000Z" });
    expect((await getTask(ctx, task.id))?.remindedAt).toBeNull();
    expect((await getTask(ctx, task.id))?.dueAt).toBe("2026-10-18T10:00:00.000Z");
  });

  it("marks a past reminder fired and seen on create, update and bulk update", async () => {
    const ctx = await createTestCtx({
      tz: "UTC",
      now: () => new Date("2026-10-17T12:00:00.000Z"),
    });
    const board = await createBoard(ctx, { name: "Past" });
    const created = await createTask(ctx, {
      boardId: board.id,
      title: "Created in the past",
      dueAt: "2026-10-17T10:00:00.000Z",
      remindOffset: 0,
    });
    expect(created.remindedAt).toBe("2026-10-17T12:00:00.000Z");
    expect(created.reminderSeenAt).toBe("2026-10-17T12:00:00.000Z");
    expect(await fireDueReminders(ctx, ctx.now())).toEqual([]);

    const updated = await createTask(ctx, {
      boardId: board.id,
      title: "Moved into the past",
      dueAt: "2026-10-18T10:00:00.000Z",
      remindOffset: 0,
    });
    const patched = await updateTask(ctx, updated.id, { dueAt: "2026-10-17T09:00:00.000Z" });
    expect(patched.remindedAt).toBe("2026-10-17T12:00:00.000Z");
    expect(patched.reminderSeenAt).toBe("2026-10-17T12:00:00.000Z");

    const bulk = await createTask(ctx, {
      boardId: board.id,
      title: "Bulked into the past",
      dueAt: "2026-10-18T10:00:00.000Z",
      remindOffset: 0,
    });
    await bulkUpdateTasks(ctx, [bulk.id], { dueAt: "2026-10-17T08:00:00.000Z" });
    expect(await getTask(ctx, bulk.id)).toMatchObject({
      remindedAt: "2026-10-17T12:00:00.000Z",
      reminderSeenAt: "2026-10-17T12:00:00.000Z",
    });
    expect(await fireDueReminders(ctx, ctx.now())).toEqual([]);
  });

  it("keeps confirmed and unconfirmed reminders as they were when a bulk edit is undone", async () => {
    const now = new Date("2026-10-17T09:00:00.000Z");
    const ctx = await createTestCtx({ tz: "UTC", now: () => now });
    const board = await createBoard(ctx, { name: "Undo" });
    const make = async (title: string) =>
      await createTask(ctx, {
        boardId: board.id,
        title,
        dueAt: "2026-10-17T10:00:00.000Z",
        remindOffset: 0,
      });
    const confirmed = await make("Confirmed");
    const unconfirmed = await make("Unconfirmed");
    await fireDueReminders(ctx, new Date("2026-10-17T10:00:00.000Z"));
    await confirmReminders(ctx, [confirmed.id]);

    const batch = await bulkUpdateTasks(ctx, [confirmed.id, unconfirmed.id], {
      dueAt: "2026-10-18T10:00:00.000Z",
    });
    expect((await getTask(ctx, confirmed.id))?.remindedAt).toBeNull();
    expect((await getTask(ctx, unconfirmed.id))?.remindedAt).toBeNull();
    expect((await undoBatch(ctx, must(batch.batchId))).status).toBe("undone");

    const restoredConfirmed = must(await getTask(ctx, confirmed.id));
    expect(restoredConfirmed.dueAt).toBe("2026-10-17T10:00:00.000Z");
    expect(restoredConfirmed.remindedAt).toBe("2026-10-17T10:00:00.000Z");
    expect(restoredConfirmed.reminderSeenAt).not.toBeNull();

    const restoredUnconfirmed = must(await getTask(ctx, unconfirmed.id));
    expect(restoredUnconfirmed.remindedAt).toBe("2026-10-17T10:00:00.000Z");
    expect(restoredUnconfirmed.reminderSeenAt).toBeNull();
    expect((await homeTaskGroups(ctx, now)).reminders.map((t) => t.id)).toEqual([unconfirmed.id]);
    expect(await fireDueReminders(ctx, new Date("2026-10-17T11:00:00.000Z"))).toEqual([]);
  });

  it("keeps firing other reminders when one task fails", async () => {
    const now = new Date("2026-10-17T09:00:00.000Z");
    const errors: unknown[] = [];
    const ctx = await createTestCtx({
      now: () => now,
      tz: "UTC",
      onError: (_message, err) => errors.push(err),
    });
    const board = await createBoard(ctx, { name: "Failures" });
    const failing = await createTask(ctx, {
      boardId: board.id,
      title: "Fails",
      dueAt: "2026-10-17T10:00:00.000Z",
      remindOffset: 0,
    });
    const good = await createTask(ctx, {
      boardId: board.id,
      title: "Good",
      dueAt: "2026-10-17T10:00:00.000Z",
      remindOffset: 0,
    });
    await testDb(ctx).execute(sql`
      create function fail_reminder() returns trigger as $$
      begin
        if new.id = ${sql.raw(`'${failing.id}'`)} then
          raise exception 'boom';
        end if;
        return new;
      end;
      $$ language plpgsql
    `);
    await testDb(ctx).execute(sql`
      create trigger fail_reminder_trigger
      before update on tasks
      for each row
      when (new.reminded_at is not null)
      execute function fail_reminder()
    `);
    const fired = await fireDueReminders(ctx, new Date("2026-10-17T12:00:00.000Z"));
    expect(fired.map((item) => item.task.id)).toEqual([good.id]);
    expect(errors).toHaveLength(1);
    expect((await getTask(ctx, good.id))?.remindedAt).toBe("2026-10-17T12:00:00.000Z");
    expect((await getTask(ctx, failing.id))?.remindedAt).toBeNull();
  });

  it("uses the shared zone for reminderStateFor and reminderStateAfterEdit", async () => {
    const ctx = await createTestCtx({
      tz: "Asia/Tokyo",
      sharedTz: "UTC",
      now: () => new Date("2026-12-29T08:00:00.000Z"),
    });
    expect(reminderStateFor(ctx, "2026-12-29", 0, new Date("2026-12-29T08:59:00.000Z"))).toEqual({
      remindedAt: null,
      reminderSeenAt: null,
    });
    expect(reminderStateFor(ctx, "2026-12-29", 0, new Date("2026-12-29T09:01:00.000Z"))).toEqual({
      remindedAt: "2026-12-29T09:01:00.000Z",
      reminderSeenAt: "2026-12-29T09:01:00.000Z",
    });

    const before = {
      dueAt: "2026-12-29",
      remindOffset: 0,
      remindedAt: "2026-12-29T09:00:00.000Z",
      reminderSeenAt: "2026-12-29T09:00:00.000Z",
    };
    expect(
      reminderStateAfterEdit(ctx, before, "2026-12-30", 0, new Date("2026-12-30T08:59:00.000Z")),
    ).toEqual({ remindedAt: null, reminderSeenAt: null });
    expect(
      reminderStateAfterEdit(ctx, before, "2026-12-30", 0, new Date("2026-12-30T09:01:00.000Z")),
    ).toEqual({
      remindedAt: "2026-12-30T09:01:00.000Z",
      reminderSeenAt: "2026-12-30T09:01:00.000Z",
    });
  });

  it("fires due reminders in creation time and id order", async () => {
    const now = new Date("2026-10-17T09:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now, tz: "UTC" });
    const board = await createBoard(ctx, { name: "Order" });
    const tasks = [];
    for (const title of ["A", "B", "C"]) {
      tasks.push(
        await createTask(ctx, {
          boardId: board.id,
          title,
          dueAt: "2026-10-17T10:00:00.000Z",
          remindOffset: 0,
        }),
      );
    }
    await ctx.ws
      .update(tasksTable)
      .set({ createdAt: "2026-01-01T00:00:03.000Z" })
      .where(eq(tasksTable.id, must(tasks[0]).id));
    await ctx.ws
      .update(tasksTable)
      .set({ createdAt: "2026-01-01T00:00:01.000Z" })
      .where(eq(tasksTable.id, must(tasks[1]).id));
    await ctx.ws
      .update(tasksTable)
      .set({ createdAt: "2026-01-01T00:00:02.000Z" })
      .where(eq(tasksTable.id, must(tasks[2]).id));
    const fired = await fireDueReminders(ctx, new Date("2026-10-17T12:00:00.000Z"));
    expect(fired.map((item) => item.task.id)).toEqual([
      must(tasks[1]).id,
      must(tasks[2]).id,
      must(tasks[0]).id,
    ]);
  });
});
