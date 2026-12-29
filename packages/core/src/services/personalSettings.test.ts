import { describe, expect, it } from "vitest";
import {
  bulkUpdateTasks,
  calendarTasks,
  completeTask,
  createBoard,
  createTask,
  fireDueReminders,
  getTask,
  homeTaskGroups,
  listBoards,
  listTasks,
  moveTaskToDay,
  updateTask,
} from "../index";
import { createTestCtx, testDb } from "../testing";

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
      db: testDb(alex),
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
      (await fireDueReminders(ctx, new Date("2026-12-29T09:00:00.000Z"))).map((item) => item.task.id),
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
      db: testDb(alex),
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

  it("keeps the shared clock when moving a repeating task to another day across DST changes", async () => {
    // Shared Los Angeles switches to PDT on 2027-03-14; caller Auckland is still on NZDT until April.
    const sharedTz = "America/Los_Angeles";
    const auckland = await createTestCtx({
      actor: "alex",
      tz: "Pacific/Auckland",
      sharedTz,
      now: () => new Date("2027-03-13T12:00:00.000Z"),
    });
    const board = await createBoard(auckland, { name: "Shared clock" });
    const dueAt = "2027-03-13T21:00:00.000Z"; // Auckland Mar 14 10:00, Los Angeles Mar 13 13:00
    const make = async (title: string) =>
      await createTask(auckland, {
        boardId: board.id,
        title,
        dueAt,
        recurrence: "daily",
      });
    const expected = "2027-03-14T20:00:00.000Z"; // Los Angeles Mar 14 13:00 PDT, Auckland Mar 15 09:00 NZDT

    const first = await make("Move endpoint");
    expect(first.recurrenceClock).toBe("13:00");
    const moved = await moveTaskToDay(auckland, first.id, "2027-03-15");
    expect(moved).toMatchObject({
      dueAt: expected,
      dueHasTime: true,
      recurrenceClock: "13:00",
    });

    const second = await make("Date-only edit");
    const edited = await updateTask(auckland, second.id, { dueAt: "2027-03-15" });
    expect(edited).toMatchObject({ dueAt: expected, dueHasTime: true, recurrenceClock: "13:00" });

    const third = await make("Bulk edit");
    await bulkUpdateTasks(auckland, [third.id], { dueAt: "2027-03-15" });
    expect(await getTask(auckland, third.id)).toMatchObject({
      dueAt: expected,
      dueHasTime: true,
      recurrenceClock: "13:00",
    });

    // A calendar drag / tomorrow shortcut sends the same caller wall clock as an instant.
    const fourth = await make("Instant day move");
    const dayMove = await updateTask(auckland, fourth.id, {
      dueAt: "2027-03-14T21:00:00.000Z", // Auckland Mar 15 10:00 NZDT
    });
    expect(dayMove).toMatchObject({ dueAt: expected, dueHasTime: true, recurrenceClock: "13:00" });

    // Really changing the time changes the shared clock.
    const retimed = await updateTask(auckland, third.id, { dueAt: "2027-03-15T11:00" });
    expect(retimed).toMatchObject({
      dueAt: "2027-03-14T22:00:00.000Z",
      dueHasTime: true,
      recurrenceClock: "15:00",
    });
  });

  it("keeps a shared Auckland clock for a Los Angeles caller across the caller's DST change", async () => {
    const losAngeles = await createTestCtx({
      actor: "alex",
      tz: "America/Los_Angeles",
      sharedTz: "Pacific/Auckland",
      now: () => new Date("2027-03-13T12:00:00.000Z"),
    });
    const board = await createBoard(losAngeles, { name: "LA caller" });
    const task = await createTask(losAngeles, {
      boardId: board.id,
      title: "Daily",
      dueAt: "2027-03-13T20:00:00.000Z", // Los Angeles Mar 13 12:00 PST, Auckland Mar 14 09:00 NZDT
      recurrence: "daily",
    });
    expect(task.recurrenceClock).toBe("09:00");
    const moved = await moveTaskToDay(losAngeles, task.id, "2027-03-15");
    expect(moved).toMatchObject({
      dueAt: "2027-03-15T20:00:00.000Z", // Auckland Mar 16 09:00 NZDT, Los Angeles Mar 15 13:00 PDT
      dueHasTime: true,
      recurrenceClock: "09:00",
    });
  });

  it("keeps a Karachi shared clock for an Auckland caller across Auckland's DST change", async () => {
    const auckland = await createTestCtx({
      actor: "alex",
      tz: "Pacific/Auckland",
      sharedTz: "Asia/Karachi",
      now: () => new Date("2027-04-02T12:00:00.000Z"),
    });
    const board = await createBoard(auckland, { name: "Karachi clock" });
    const task = await createTask(auckland, {
      boardId: board.id,
      title: "Daily",
      dueAt: "2027-04-03T05:00:00.000Z", // Auckland Apr 3 18:00 NZDT, Karachi Apr 3 10:00
      recurrence: "daily",
    });
    expect(task.recurrenceClock).toBe("10:00");
    const moved = await moveTaskToDay(auckland, task.id, "2027-04-05");
    expect(moved).toMatchObject({
      dueAt: "2027-04-05T05:00:00.000Z", // Karachi Apr 5 10:00, Auckland Apr 5 17:00 NZST
      dueHasTime: true,
      recurrenceClock: "10:00",
    });
  });

  it("computes recurrenceDay in the shared zone when updateTask changes the rule or due date", async () => {
    const ctx = await createTestCtx({
      tz: "Asia/Tokyo",
      sharedTz: "America/Los_Angeles",
      now: () => new Date("2027-01-15T12:00:00.000Z"),
    });
    const board = await createBoard(ctx, { name: "Monthly" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Monthly",
      dueAt: "2027-01-31T20:30:00.000Z", // Jan 31 12:30 in Los Angeles, Feb 1 in Tokyo
      recurrence: "weekly",
    });
    expect(task.recurrenceClock).toBe("12:30");
    expect(task.recurrenceDay).toBeNull();
    const monthly = await updateTask(ctx, task.id, { recurrence: "monthly" });
    expect(monthly.recurrenceDay).toBe(31);
    const moved = await updateTask(ctx, monthly.id, { dueAt: "2027-02-28T20:30:00.000Z" });
    expect(moved).toMatchObject({ recurrenceClock: "12:30", recurrenceDay: 28 });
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
