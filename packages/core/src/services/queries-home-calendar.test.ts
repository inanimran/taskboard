import { describe, expect, it } from "vitest";
import {
  boardCards,
  calendarTasks,
  completeTask,
  createBoard,
  createProperty,
  createTask,
  createTestCtx,
  homeTaskGroups,
  listTasks,
  moveTaskToDay,
  ServiceError,
  updateBoard,
} from "../index";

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

describe("home groups", () => {
  it("uses local day boundaries in a non-UTC zone", () => {
    const asOf = new Date("2026-10-16T20:00:00.000Z"); // 01:00 on 17 Oct in Karachi
    const ctx = createTestCtx({ tz: "Asia/Karachi", now: () => asOf });
    const board = createBoard(ctx, { name: "Home" });
    const id = (title: string, dueAt?: string, parentTaskId?: string) =>
      createTask(ctx, { boardId: board.id, title, dueAt, parentTaskId }).id;

    const overdueAll = id("overdue all-day", "2026-10-16");
    const overdueTimed = id("overdue timed", "2026-10-16T18:00:00.000Z"); // 23:00 local on the 16th
    const todayAll = id("today all-day", "2026-10-17");
    const todayTimed = id("today timed", "2026-10-16T20:30:00.000Z"); // 01:30 local on the 17th
    const tomorrowTimed = id("tomorrow timed", "2026-10-17T19:30:00.000Z"); // 00:30 local on the 18th
    const upcomingAll = id("upcoming all-day", "2026-10-18");
    const sevenDays = id("seven days", "2026-10-24");
    const later = id("later", "2026-10-25");
    const noDate = id("no date");
    id("subtask no date", undefined, noDate);

    const groups = homeTaskGroups(ctx, asOf);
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
    expect(groups.counts).toEqual({ overdue: 2, today: 2, upcoming: 3, noDate: 1, doneToday: 0 });
  });

  it("caps noDate and doneToday at 20 newest first, omits notes, and reports true counts", () => {
    let tick = Date.parse("2026-10-17T10:00:00.000Z");
    const ctx = createTestCtx({
      now: () => {
        tick += 60_000;
        return new Date(tick);
      },
    });
    const board = createBoard(ctx, { name: "Home" });
    const noDateIds: string[] = [];
    for (let i = 0; i < 22; i++) {
      noDateIds.push(createTask(ctx, { boardId: board.id, title: `No date ${i}`, notes: `secret ${i}` }).id);
    }
    const doneIds: string[] = [];
    for (let i = 0; i < 22; i++) {
      const task = createTask(ctx, { boardId: board.id, title: `Done ${i}` });
      completeTask(ctx, task.id);
      doneIds.push(task.id);
    }

    const groups = homeTaskGroups(ctx);
    expect(groups.noDate).toHaveLength(20);
    expect(groups.noDate.map((t) => t.id)).toEqual(noDateIds.slice(2).reverse());
    expect(groups.doneToday).toHaveLength(20);
    expect(groups.doneToday.map((t) => t.id)).toEqual(doneIds.slice(2).reverse());
    expect(groups.counts).toEqual({ overdue: 0, today: 0, upcoming: 0, noDate: 22, doneToday: 22 });
    expect(groups.noDate[0]).not.toHaveProperty("notes");
    expect(groups.noDate[0]?.hasNotes).toBe(true);
    expect(groups.doneToday[0]).not.toHaveProperty("notes");
  });
});

describe("calendar", () => {
  it("returns all-day and timed tasks inside the local range and moves keeping wall time", () => {
    const ctx = createTestCtx({
      tz: "America/New_York",
      now: () => new Date("2026-10-30T12:00:00.000Z"),
    });
    const board = createBoard(ctx, { name: "Calendar" });
    const allDay = createTask(ctx, {
      boardId: board.id,
      title: "All day",
      notes: "calendar notes stay out of the payload",
      dueAt: "2026-11-01",
    });
    const lateTimed = createTask(ctx, {
      boardId: board.id,
      title: "Late",
      dueAt: "2026-11-02T03:30:00.000Z", // 22:30 EDT on 1 Nov
    });
    const morning = createTask(ctx, {
      boardId: board.id,
      title: "Morning",
      dueAt: "2026-11-02T14:00:00.000Z", // 09:00 EST on 2 Nov
    });
    createTask(ctx, {
      boardId: board.id,
      title: "Outside",
      dueAt: "2026-11-03T05:00:00.000Z", // 00:00 EST on 3 Nov
    });

    const items = calendarTasks(ctx, "2026-11-01", "2026-11-02");
    expect(items.map((t) => t.id)).toEqual([allDay.id, lateTimed.id, morning.id]);
    expect(items.map((t) => t.day)).toEqual(["2026-11-01", "2026-11-01", "2026-11-02"]);
    expect(items[0]?.at).toBeNull();
    expect(items[0]).not.toHaveProperty("notes");
    expect(items[0]?.hasNotes).toBe(true);
    expect(items[2]?.at).toBe("2026-11-02T14:00:00.000Z");

    expectError(() => calendarTasks(ctx, "2026-11-02", "2026-11-01"), "invalid");

    const timedAcrossDst = createTask(ctx, {
      boardId: board.id,
      title: "Across DST",
      dueAt: "2026-10-31T13:00:00.000Z", // 09:00 EDT
    });
    const moved = moveTaskToDay(ctx, timedAcrossDst.id, "2026-11-02");
    expect(moved.dueAt).toBe("2026-11-02T14:00:00.000Z"); // still 09:00 local, now EST
    expect(moved.dueHasTime).toBe(true);

    const movedAllDay = moveTaskToDay(ctx, allDay.id, "2026-11-03");
    expect(movedAllDay.dueAt).toBe("2026-11-03");
    expect(movedAllDay.dueHasTime).toBe(false);

    completeTask(ctx, allDay.id);
    expectError(() => moveTaskToDay(ctx, allDay.id, "2026-11-04"), "invalid");
  });
});

describe("unknown property in filters and sorts", () => {
  function expectInvalidMessage(fn: () => unknown, message: string): void {
    try {
      fn();
    } catch (error) {
      expect(error).toBeInstanceOf(ServiceError);
      expect((error as ServiceError).code).toBe("invalid");
      expect((error as ServiceError).message).toBe(message);
      return;
    }
    throw new Error(`expected ServiceError: ${message}`);
  }

  it("rejects an unknown property name in a filter or sort", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Props" });
    const other = createBoard(ctx, { name: "Other" });
    const otherProp = createProperty(ctx, other.id, { name: "Other", type: "text" });
    createTask(ctx, { boardId: board.id, title: "Task" });

    expectInvalidMessage(
      () => listTasks(ctx, { property: "Nope", propertyOp: "is_empty" }),
      'property: there is no property "Nope"',
    );
    expectInvalidMessage(
      () => listTasks(ctx, { boardId: board.id, property: "Nope" }),
      'property: there is no property "Nope" on this board',
    );
    expectInvalidMessage(
      () => listTasks(ctx, { sortByProperty: "Nope" }),
      'sortByProperty: there is no property "Nope"',
    );
    expectInvalidMessage(
      () => listTasks(ctx, { boardId: board.id, sortByProperty: "Nope" }),
      'sortByProperty: there is no property "Nope" on this board',
    );
    expectInvalidMessage(
      () => boardCards(ctx, board.id, { property: "Nope", propertyOp: "is_empty" }),
      'property: there is no property "Nope" on this board',
    );
    expectInvalidMessage(
      () => boardCards(ctx, board.id, { sortByProperty: "Nope" }),
      'sortByProperty: there is no property "Nope" on this board',
    );
    expectInvalidMessage(
      () => listTasks(ctx, { boardId: board.id, property: otherProp.id }),
      "property: that property is not on this board",
    );
    expectInvalidMessage(
      () => listTasks(ctx, { boardId: board.id, sortByProperty: otherProp.id }),
      "sortByProperty: that property is not on this board",
    );
  });
});

describe("task search", () => {
  it("matches task identifiers case-insensitively, including retired board keys", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Website" });
    const first = createTask(ctx, { boardId: board.id, title: "Fix nav" });
    const second = createTask(ctx, { boardId: board.id, title: "Write docs" });

    expect(listTasks(ctx, { q: "web-1" }).tasks.map((t) => t.id)).toEqual([first.id]);
    expect(listTasks(ctx, { q: "WEB-2" }).tasks.map((t) => t.id)).toEqual([second.id]);

    updateBoard(ctx, board.id, { key: "SITE" });
    expect(listTasks(ctx, { q: "web-1" }).tasks.map((t) => t.id)).toEqual([first.id]);
    expect(listTasks(ctx, { q: "site-2" }).tasks.map((t) => t.id)).toEqual([second.id]);
    expect(listTasks(ctx, { q: "docs" }).tasks.map((t) => t.id)).toEqual([second.id]);
  });
});
