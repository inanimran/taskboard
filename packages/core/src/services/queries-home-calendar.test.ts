import { tasks as tasksTable } from "@taskboard/database/schema";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  boardCards,
  calendarTasks,
  completeTask,
  createBoard,
  createProperty,
  createTask,
  homeTaskGroups,
  listTasks,
  moveTaskToDay,
  ServiceError,
  updateBoard,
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

describe("home groups", () => {
  it("uses local day boundaries in a non-UTC zone", async () => {
    const asOf = new Date("2026-10-16T20:00:00.000Z"); // 01:00 on 17 Oct in Karachi
    const ctx = await createTestCtx({ tz: "Asia/Karachi", now: () => asOf });
    const board = await createBoard(ctx, { name: "Home" });
    const id = async (title: string, dueAt?: string, parentTaskId?: string) =>
      (await createTask(ctx, { boardId: board.id, title, dueAt, parentTaskId })).id;

    const overdueAll = await id("overdue all-day", "2026-10-16");
    const overdueTimed = await id("overdue timed", "2026-10-16T18:00:00.000Z"); // 23:00 local on the 16th
    const todayAll = await id("today all-day", "2026-10-17");
    const todayTimed = await id("today timed", "2026-10-16T20:30:00.000Z"); // 01:30 local on the 17th
    const tomorrowTimed = await id("tomorrow timed", "2026-10-17T19:30:00.000Z"); // 00:30 local on the 18th
    const upcomingAll = await id("upcoming all-day", "2026-10-18");
    const sevenDays = await id("seven days", "2026-10-24");
    const later = await id("later", "2026-10-25");
    const noDate = await id("no date");
    await id("subtask no date", undefined, noDate);

    const groups = await homeTaskGroups(ctx, asOf);
    expect(groups.overdue.map((t) => t.id).sort()).toEqual([overdueAll, overdueTimed].sort());
    expect(groups.today.map((t) => t.id).sort()).toEqual([todayAll, todayTimed].sort());
    expect(groups.upcoming.map((t) => t.id).sort()).toEqual([tomorrowTimed, upcomingAll, sevenDays].sort());
    expect(groups).not.toHaveProperty("later");
    expect(
      [...groups.overdue, ...groups.today, ...groups.upcoming, ...groups.noDate, ...groups.doneToday].map(
        (t) => t.id,
      ),
    ).not.toContain(later);
    expect(groups.noDate.map((t) => t.id)).toEqual([noDate]);
    expect(groups.today[0]?.boardName).toBe("Home");
    expect(groups.counts).toEqual({
      overdue: 2,
      today: 2,
      upcoming: 3,
      noDate: 1,
      doneToday: 0,
      assignedToYou: 0,
    });
  });

  it("caps noDate and doneToday at 20 newest first, omits notes, and reports true counts", async () => {
    let tick = Date.parse("2026-10-17T10:00:00.000Z");
    const ctx = await createTestCtx({
      now: () => {
        tick += 60_000;
        return new Date(tick);
      },
    });
    const board = await createBoard(ctx, { name: "Home" });
    const noDateIds: string[] = [];
    for (let i = 0; i < 22; i++) {
      noDateIds.push(
        (await createTask(ctx, { boardId: board.id, title: `No date ${i}`, notes: `secret ${i}` })).id,
      );
    }
    const doneIds: string[] = [];
    for (let i = 0; i < 22; i++) {
      const task = await createTask(ctx, { boardId: board.id, title: `Done ${i}` });
      await completeTask(ctx, task.id);
      doneIds.push(task.id);
    }

    const groups = await homeTaskGroups(ctx);
    expect(groups.noDate).toHaveLength(20);
    expect(groups.noDate.map((t) => t.id)).toEqual(noDateIds.slice(2).reverse());
    expect(groups.doneToday).toHaveLength(20);
    expect(groups.doneToday.map((t) => t.id)).toEqual(doneIds.slice(2).reverse());
    expect(groups.counts).toEqual({
      overdue: 0,
      today: 0,
      upcoming: 0,
      noDate: 22,
      doneToday: 22,
      assignedToYou: 0,
    });
    expect(groups.noDate[0]).not.toHaveProperty("notes");
    expect(groups.noDate[0]?.hasNotes).toBe(true);
    expect(groups.doneToday[0]).not.toHaveProperty("notes");
  });
});

describe("calendar", () => {
  it("returns all-day and timed tasks inside the local range and moves keeping wall time", async () => {
    const ctx = await createTestCtx({
      tz: "America/New_York",
      now: () => new Date("2026-10-30T12:00:00.000Z"),
    });
    const board = await createBoard(ctx, { name: "Calendar" });
    const allDay = await createTask(ctx, {
      boardId: board.id,
      title: "All day",
      notes: "calendar notes stay out of the payload",
      dueAt: "2026-11-01",
    });
    const lateTimed = await createTask(ctx, {
      boardId: board.id,
      title: "Late",
      dueAt: "2026-11-02T03:30:00.000Z", // 22:30 EDT on 1 Nov
    });
    const morning = await createTask(ctx, {
      boardId: board.id,
      title: "Morning",
      dueAt: "2026-11-02T14:00:00.000Z", // 09:00 EST on 2 Nov
    });
    await createTask(ctx, {
      boardId: board.id,
      title: "Outside",
      dueAt: "2026-11-03T05:00:00.000Z", // 00:00 EST on 3 Nov
    });

    const items = await calendarTasks(ctx, "2026-11-01", "2026-11-02");
    expect(items.map((t) => t.id)).toEqual([allDay.id, lateTimed.id, morning.id]);
    expect(items.map((t) => t.day)).toEqual(["2026-11-01", "2026-11-01", "2026-11-02"]);
    expect(items[0]?.at).toBeNull();
    expect(items[0]).not.toHaveProperty("notes");
    expect(items[0]?.hasNotes).toBe(true);
    expect(items[2]?.at).toBe("2026-11-02T14:00:00.000Z");

    await expectError(async () => await calendarTasks(ctx, "2026-11-02", "2026-11-01"), "invalid");

    const timedAcrossDst = await createTask(ctx, {
      boardId: board.id,
      title: "Across DST",
      dueAt: "2026-10-31T13:00:00.000Z", // 09:00 EDT
    });
    const moved = await moveTaskToDay(ctx, timedAcrossDst.id, "2026-11-02");
    expect(moved.dueAt).toBe("2026-11-02T14:00:00.000Z"); // still 09:00 local, now EST
    expect(moved.dueHasTime).toBe(true);

    const movedAllDay = await moveTaskToDay(ctx, allDay.id, "2026-11-03");
    expect(movedAllDay.dueAt).toBe("2026-11-03");
    expect(movedAllDay.dueHasTime).toBe(false);

    await completeTask(ctx, allDay.id);
    await expectError(async () => await moveTaskToDay(ctx, allDay.id, "2026-11-04"), "invalid");
  });
});

describe("unknown property in filters and sorts", () => {
  async function expectInvalidMessage(fn: () => Promise<unknown>, message: string): Promise<void> {
    try {
      await fn();
    } catch (error) {
      expect(error).toBeInstanceOf(ServiceError);
      expect((error as ServiceError).code).toBe("invalid");
      expect((error as ServiceError).message).toBe(message);
      return;
    }
    throw new Error(`expected ServiceError: ${message}`);
  }

  it("rejects an unknown property name in a filter or sort", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Props" });
    const other = await createBoard(ctx, { name: "Other" });
    const otherProp = await createProperty(ctx, other.id, { name: "Other", type: "text" });
    await createTask(ctx, { boardId: board.id, title: "Task" });

    await expectInvalidMessage(
      async () => await listTasks(ctx, { property: "Nope", propertyOp: "is_empty" }),
      'property: there is no property "Nope"',
    );
    await expectInvalidMessage(
      async () => await listTasks(ctx, { boardId: board.id, property: "Nope" }),
      'property: there is no property "Nope" on this board',
    );
    await expectInvalidMessage(
      async () => await listTasks(ctx, { sortByProperty: "Nope" }),
      'sortByProperty: there is no property "Nope"',
    );
    await expectInvalidMessage(
      async () => await listTasks(ctx, { boardId: board.id, sortByProperty: "Nope" }),
      'sortByProperty: there is no property "Nope" on this board',
    );
    await expectInvalidMessage(
      async () => await boardCards(ctx, board.id, { property: "Nope", propertyOp: "is_empty" }),
      'property: there is no property "Nope" on this board',
    );
    await expectInvalidMessage(
      async () => await boardCards(ctx, board.id, { sortByProperty: "Nope" }),
      'sortByProperty: there is no property "Nope" on this board',
    );
    await expectInvalidMessage(
      async () => await listTasks(ctx, { boardId: board.id, property: otherProp.id }),
      "property: that property is not on this board",
    );
    await expectInvalidMessage(
      async () => await listTasks(ctx, { boardId: board.id, sortByProperty: otherProp.id }),
      "sortByProperty: that property is not on this board",
    );
  });
});

describe("due order across time zones", () => {
  const cases = [
    {
      name: "New York",
      tz: "America/New_York",
      asOf: "2026-12-28T12:00:00.000Z",
      tasks: [
        { title: "day 29 all-day", dueAt: "2026-12-29" },
        { title: "day 29 late timed", dueAt: "2026-12-30T02:00:00.000Z" },
        { title: "day 30 all-day", dueAt: "2026-12-30" },
      ],
      expected: ["day 29 all-day", "day 29 late timed", "day 30 all-day"],
    },
    {
      name: "Auckland",
      tz: "Pacific/Auckland",
      asOf: "2026-12-27T23:00:00.000Z",
      tasks: [
        { title: "day 29 all-day", dueAt: "2026-12-29" },
        { title: "day 29 early timed", dueAt: "2026-12-28T15:00:00.000Z" },
        { title: "day 29 late timed", dueAt: "2026-12-29T06:00:00.000Z" },
        { title: "day 30 all-day", dueAt: "2026-12-30" },
      ],
      expected: ["day 29 all-day", "day 29 early timed", "day 29 late timed", "day 30 all-day"],
    },
    {
      name: "UTC",
      tz: "UTC",
      asOf: "2026-12-28T12:00:00.000Z",
      tasks: [
        { title: "day 30 all-day", dueAt: "2026-12-30" },
        { title: "day 29 evening", dueAt: "2026-12-29T18:00:00.000Z" },
        { title: "day 29 all-day", dueAt: "2026-12-29" },
        { title: "day 29 morning", dueAt: "2026-12-29T02:00:00.000Z" },
      ],
      expected: ["day 29 all-day", "day 29 morning", "day 29 evening", "day 30 all-day"],
    },
  ];

  for (const item of cases) {
    it(`orders home, task lists and pages by local day then time in ${item.name}`, async () => {
      const asOf = new Date(item.asOf);
      const ctx = await createTestCtx({ tz: item.tz, now: () => asOf });
      const board = await createBoard(ctx, { name: `Order ${item.name}` });
      for (const task of item.tasks) {
        await createTask(ctx, { boardId: board.id, ...task });
      }

      const groups = await homeTaskGroups(ctx, asOf);
      expect(groups.upcoming.map((task) => task.title)).toEqual(item.expected);

      const listed = await listTasks(ctx, { boardId: board.id });
      expect(listed.tasks.map((task) => task.title)).toEqual(item.expected);

      const paged: Array<string | null> = [];
      for (let offset = 0; offset < item.expected.length; offset++) {
        const page = await listTasks(ctx, { boardId: board.id }, { limit: 1, offset });
        paged.push(...page.tasks.map((task) => task.title));
      }
      expect(paged).toEqual(item.expected);
    });
  }
});

describe("home and calendar tie order", () => {
  it("breaks equal due and title ties by creation time and id", async () => {
    const now = new Date("2026-10-17T10:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now, tz: "UTC" });
    const board = await createBoard(ctx, { name: "Tie order" });
    const tasks = [];
    for (let i = 0; i < 3; i++) {
      tasks.push(
        await createTask(ctx, {
          boardId: board.id,
          title: "Same",
          dueAt: "2026-10-17",
        }),
      );
    }
    const createdAt = ["2026-01-01T00:00:03.000Z", "2026-01-01T00:00:01.000Z", "2026-01-01T00:00:02.000Z"];
    for (const [index, task] of tasks.entries()) {
      await ctx.db
        .update(tasksTable)
        .set({ createdAt: must(createdAt[index]) })
        .where(eq(tasksTable.id, task.id));
    }
    const expected = [must(tasks[1]).id, must(tasks[2]).id, must(tasks[0]).id];
    expect((await calendarTasks(ctx, "2026-10-17", "2026-10-17")).map((task) => task.id)).toEqual(expected);
    expect((await homeTaskGroups(ctx, now)).today.map((task) => task.id)).toEqual(expected);
  });
});

describe("task search", () => {
  it("matches task identifiers case-insensitively, including retired board keys", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Website" });
    const first = await createTask(ctx, { boardId: board.id, title: "Fix nav" });
    const second = await createTask(ctx, { boardId: board.id, title: "Write docs" });

    expect((await listTasks(ctx, { q: "web-1" })).tasks.map((t) => t.id)).toEqual([first.id]);
    expect((await listTasks(ctx, { q: "WEB-2" })).tasks.map((t) => t.id)).toEqual([second.id]);

    await updateBoard(ctx, board.id, { key: "SITE" });
    expect((await listTasks(ctx, { q: "web-1" })).tasks.map((t) => t.id)).toEqual([first.id]);
    expect((await listTasks(ctx, { q: "site-2" })).tasks.map((t) => t.id)).toEqual([second.id]);
    expect((await listTasks(ctx, { q: "docs" })).tasks.map((t) => t.id)).toEqual([second.id]);
  });
});
