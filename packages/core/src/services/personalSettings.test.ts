import { describe, expect, it } from "vitest";
import {
  calendarTasks,
  completeTask,
  createBoard,
  createTask,
  fireDueReminders,
  getTask,
  homeTaskGroups,
  listBoards,
  listTasks,
} from "../index";
import { createTestCtx } from "../testing";

describe("personal and shared time zones", () => {
  it("gives two people in different zones different today, overdue, filters and calendar days", async () => {
    const asOf = new Date("2026-12-28T16:30:00.000Z");
    const alex = await createTestCtx({
      actor: "alex",
      tz: "America/Los_Angeles",
      sharedTz: "UTC",
      now: () => asOf,
    });
    const blair = await createTestCtx({
      db: alex.db,
      actor: "blair",
      tz: "Asia/Tokyo",
      sharedTz: "UTC",
      now: () => asOf,
    });
    const board = await createBoard(alex, { name: "Shared" });
    const dec28 = await createTask(alex, { boardId: board.id, title: "28", dueAt: "2026-12-28" });
    const dec29 = await createTask(alex, { boardId: board.id, title: "29", dueAt: "2026-12-29" });
    const timed = await createTask(alex, {
      boardId: board.id,
      title: "Timed",
      dueAt: "2026-12-29T03:00:00.000Z", // 28 Dec 19:00 in Los Angeles, 29 Dec 12:00 in Tokyo
    });

    const alexHome = await homeTaskGroups(alex, asOf);
    const blairHome = await homeTaskGroups(blair, asOf);
    expect(alexHome.overdue).toEqual([]);
    expect(alexHome.today.map((task) => task.id).sort()).toEqual([dec28.id, timed.id].sort());
    expect(alexHome.upcoming.map((task) => task.id)).toEqual([dec29.id]);
    expect(blairHome.overdue.map((task) => task.id)).toEqual([dec28.id]);
    expect(blairHome.today.map((task) => task.id).sort()).toEqual([dec29.id, timed.id].sort());
    expect(blairHome.upcoming).toEqual([]);

    expect((await listBoards(alex)).find((item) => item.id === board.id)?.overdueCount).toBe(0);
    expect((await listBoards(blair)).find((item) => item.id === board.id)?.overdueCount).toBe(1);

    const alexDay = (await calendarTasks(alex, "2026-12-28", "2026-12-28")).map((task) => task.id);
    expect(alexDay.sort()).toEqual([dec28.id, timed.id].sort());
    expect(await calendarTasks(blair, "2026-12-28", "2026-12-28")).toMatchObject([
      { id: dec28.id, day: "2026-12-28" },
    ]);
    expect((await calendarTasks(blair, "2026-12-29", "2026-12-29")).map((task) => task.day)).toEqual([
      "2026-12-29",
      "2026-12-29",
    ]);

    const alexFiltered = await listTasks(alex, { dueFrom: "2026-12-28", dueTo: "2026-12-28" });
    expect(alexFiltered.tasks.map((task) => task.id).sort()).toEqual([dec28.id, timed.id].sort());
    const blairFiltered = await listTasks(blair, { dueFrom: "2026-12-28", dueTo: "2026-12-28" });
    expect(blairFiltered.tasks.map((task) => task.id)).toEqual([dec28.id]);
  });

  it("fires whole-day reminders in the shared zone, not the person's zone", async () => {
    const now = new Date("2026-12-28T12:00:00.000Z");
    const ctx = await createTestCtx({
      tz: "Asia/Tokyo",
      sharedTz: "UTC",
      now: () => now,
    });
    const board = await createBoard(ctx, { name: "Reminders" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "All day",
      dueAt: "2026-12-29",
      remindOffset: 0,
    });
    expect((await getTask(ctx, task.id))?.remindAt).toBe("2026-12-29T09:00:00.000Z");
    // 00:00Z is 09:00 in Tokyo, but reminders use the shared UTC zone.
    expect(await fireDueReminders(ctx, new Date("2026-12-29T00:00:00.000Z"))).toEqual([]);
    expect(
      (await fireDueReminders(ctx, new Date("2026-12-29T09:00:00.000Z"))).map((item) => item.id),
    ).toEqual([task.id]);
  });

  it("keeps a repeating task's shared clock time over a daylight saving change, whoever completes it", async () => {
    let now = new Date("2027-03-13T18:00:00.000Z");
    const sharedTz = "America/New_York";
    const alex = await createTestCtx({
      actor: "alex",
      tz: "Europe/Berlin",
      sharedTz,
      now: () => now,
    });
    const blair = await createTestCtx({
      db: alex.db,
      actor: "blair",
      tz: "Asia/Tokyo",
      sharedTz,
      now: () => now,
    });
    const board = await createBoard(alex, { name: "Repeat" });
    const task = await createTask(alex, {
      boardId: board.id,
      title: "Daily at 10",
      dueAt: "2027-03-13T15:00:00.000Z", // 10:00 in New York, the day before DST starts
      recurrence: "daily",
    });
    expect(task.recurrenceClock).toBe("10:00");

    const first = await completeTask(blair, task.id, { at: now.toISOString() });
    expect(first.spawned?.dueAt).toBe("2027-03-14T14:00:00.000Z"); // 10:00 EDT
    expect(first.spawned?.recurrenceClock).toBe("10:00");

    now = new Date("2027-03-14T18:00:00.000Z");
    const second = await completeTask(alex, first.spawned?.id as string, { at: now.toISOString() });
    expect(second.spawned?.dueAt).toBe("2027-03-15T14:00:00.000Z"); // still 10:00 EDT
  });

  it("reads a typed wall clock in the caller's zone but stores the repeat clock in the shared zone", async () => {
    const now = new Date("2027-03-13T12:00:00.000Z");
    const ctx = await createTestCtx({
      tz: "Europe/Berlin",
      sharedTz: "America/New_York",
      now: () => now,
    });
    const board = await createBoard(ctx, { name: "Typed" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Typed",
      dueAt: "2027-03-13T10:00", // 10:00 in Berlin is 04:00 in New York
      recurrence: "daily",
    });
    expect(task.dueAt).toBe("2027-03-13T09:00:00.000Z");
    expect(task.recurrenceClock).toBe("04:00");
  });
});
