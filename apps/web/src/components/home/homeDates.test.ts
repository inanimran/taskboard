import { describe, expect, it } from "vitest";
import { dateCell, dueOnDay, type HomeTask, lateText, quickDaysFor, sortSection } from "./homeDates";

const TZ = "America/New_York";
// Tuesday, 11:00 in New York.
const now = new Date("2026-12-22T16:00:00Z");
const at = { tz: TZ, now };
const task = (dueAt: string | null, fields: Partial<HomeTask> = {}) =>
  ({ dueAt, title: "Task", priority: "none", completedAt: null, ...fields }) as HomeTask;

it("sorts a day by time, then priority", () => {
  const tasks = [
    task("2026-12-22", { title: "low", priority: "low" }),
    task("2026-12-22", { title: "high", priority: "high" }),
    task("2026-12-22T22:00:00Z", { title: "5 PM" }),
    task("2026-12-22T19:00:00Z", { title: "2 PM" }),
  ];
  expect(sortSection("today", tasks, TZ).map((t) => t.title)).toEqual(["2 PM", "5 PM", "high", "low"]);
});

describe("dateCell", () => {
  it("counts overdue days in the time zone, and shows the time on the day itself", () => {
    expect(dateCell("overdue", task("2026-12-21"), undefined, at)).toBe("1 day");
    // 23:30 on the 19th in New York is already the 20th in UTC.
    expect(dateCell("overdue", task("2026-12-20T04:30:00Z"), undefined, at)).toBe("3 days");
    expect(dateCell("overdue", task("2026-12-22T14:00:00Z"), undefined, at)).toMatch(/^9:00/);
  });

  it("names an upcoming day once", () => {
    const thursday = task("2026-12-24");
    expect(dateCell("upcoming", thursday, undefined, at)).toBe("Thu");
    expect(dateCell("upcoming", thursday, task("2026-12-24T15:00:00Z"), at)).toBe("");
    expect(dateCell("upcoming", task("2026-12-23T15:00:00Z"), undefined, at)).toMatch(/^Wed 10:00/);
    expect(dateCell("upcoming", task("2026-12-29"), thursday, at)).toBe("Dec 29");
  });
});

it("keeps the time when moving a task, unless it has passed today", () => {
  expect(dueOnDay("2026-12-20T14:00:00Z", "2026-12-22", now, TZ)).toBe("2026-12-22");
  expect(dueOnDay("2026-12-20T14:00:00Z", "2026-12-23", now, TZ)).toBe("2026-12-23T14:00:00.000Z");
  expect(dueOnDay("2026-12-20", "2026-12-23", now, TZ)).toBe("2026-12-23");
});

it("offers only the days that change something", () => {
  expect(quickDaysFor("2026-12-22", now, TZ)).toEqual(["tomorrow", "next-week"]);
  // Due today at 9:00, so overdue: moving it to today drops the time.
  expect(quickDaysFor("2026-12-22T14:00:00.000Z", now, TZ)).toContain("today");
});

it("says how late a reminder is", () => {
  expect(lateText("2026-12-22T15:25:00Z", now)).toBe("35 min late");
  expect(lateText("2026-12-22T14:00:00Z", now)).toBe("2 hours late");
  expect(lateText("2026-12-22T16:00:00Z", now)).toBeNull();
});
