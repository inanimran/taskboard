import { describe, expect, it } from "vitest";
import {
  addDays,
  dayKey,
  dueDay,
  formatClock,
  formatClockShort,
  isDateOnly,
  isDateString,
  isTaskDueValue,
  reminderFor,
  zonedParts,
  zonedTimeToUtc,
} from "./time";

const KHI = "Asia/Karachi"; // UTC+5, no DST
const NY = "America/New_York";
const at = (iso: string) => new Date(iso);

describe("zoned time", () => {
  it("computes the local day and parts, not the UTC day", () => {
    const afterMidnight = at("2026-10-16T19:30:00Z"); // 00:30 Oct 17 in Karachi
    expect(dayKey(afterMidnight, KHI)).toBe("2026-10-17");
    expect(dayKey(afterMidnight, "UTC")).toBe("2026-10-16");
    expect(zonedParts(afterMidnight, KHI)).toEqual({ y: 2026, m: 10, d: 17, hh: 0, mm: 30, ss: 0 });
  });

  it("converts local wall time to UTC in a fixed-offset zone", () => {
    expect(zonedTimeToUtc("2026-10-17", "09:00", KHI).toISOString()).toBe("2026-10-17T04:00:00.000Z");
  });

  it("is correct across a DST change", () => {
    // New York ends DST on 2026-11-01: 09:00 is UTC-4 the day before and UTC-5 after.
    expect(zonedTimeToUtc("2026-10-31", "09:00", NY).toISOString()).toBe("2026-10-31T13:00:00.000Z");
    expect(zonedTimeToUtc("2026-11-02", "09:00", NY).toISOString()).toBe("2026-11-02T14:00:00.000Z");
    // New York starts DST on 2027-03-14: 09:00 is UTC-5 the day before and UTC-4 after.
    expect(zonedTimeToUtc("2027-03-13", "09:00", NY).toISOString()).toBe("2027-03-13T14:00:00.000Z");
    expect(zonedTimeToUtc("2027-03-14", "09:00", NY).toISOString()).toBe("2027-03-14T13:00:00.000Z");
  });

  it("moves a nonexistent local time forward and picks the earlier repeated hour", () => {
    // New York: 02:30 on 2027-03-14 does not exist, so it becomes 03:30 EDT.
    expect(zonedTimeToUtc("2027-03-14", "02:30", NY).toISOString()).toBe("2027-03-14T07:30:00.000Z");
    // London: 01:30 on 2027-03-28 does not exist, so it becomes 02:30 BST.
    expect(zonedTimeToUtc("2027-03-28", "01:30", "Europe/London").toISOString()).toBe(
      "2027-03-28T01:30:00.000Z",
    );
    // Berlin: 02:30 on 2027-03-28 does not exist, so it becomes 03:30 CEST.
    expect(zonedTimeToUtc("2027-03-28", "02:30", "Europe/Berlin").toISOString()).toBe(
      "2027-03-28T01:30:00.000Z",
    );
    // Cairo: midnight on 2027-04-30 does not exist, so it becomes 01:00 EEST.
    expect(zonedTimeToUtc("2027-04-30", "00:00", "Africa/Cairo").toISOString()).toBe(
      "2027-04-29T22:00:00.000Z",
    );
    // New York: 01:30 on 2027-11-07 happens twice; both give the earlier EDT instant.
    expect(zonedTimeToUtc("2027-11-07", "01:30", NY).toISOString()).toBe("2027-11-07T05:30:00.000Z");
  });

  it("adds calendar days across month ends", () => {
    expect(addDays("2026-10-31", 1)).toBe("2026-11-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("finds the calendar day a task is due on", () => {
    expect(dueDay(null, KHI)).toBeNull();
    expect(dueDay("2026-10-16", KHI)).toBe("2026-10-16");
    expect(dueDay("2026-10-16T22:00:00.000Z", KHI)).toBe("2026-10-17");
    expect(dueDay("2026-10-16T22:00:00.000Z", "UTC")).toBe("2026-10-16");
    expect(dueDay("not-a-date", KHI)).toBeNull();
  });
});

describe("due values", () => {
  it("distinguishes all-day dates from instants and validates real calendar days", () => {
    expect(isDateOnly("2026-10-16")).toBe(true);
    expect(isDateOnly("2026-10-16T09:00:00.000Z")).toBe(false);
    expect(isDateString("2028-02-29")).toBe(true);
    expect(isDateString("2027-02-29")).toBe(false);
    expect(isDateString("2027-02-31")).toBe(false);
    expect(isDateString("2027-02-01T00:00:00Z")).toBe(false);
  });

  it("reads the clock from its own groups, so a zone offset is not read as seconds", () => {
    expect(isTaskDueValue("2026-10-16")).toBe(true);
    expect(isTaskDueValue("2027-03-01T12:00")).toBe(true);
    expect(isTaskDueValue("2027-03-01 12:00:30")).toBe(true);
    expect(isTaskDueValue("2027-03-01T12:00+05:00")).toBe(true);
    expect(isTaskDueValue("2027-03-01T12:00:30+05:00")).toBe(true);
    expect(isTaskDueValue("2027-03-01T12:00+05:01")).toBe(true);
    expect(isTaskDueValue("2027-03-01T12:00:60Z")).toBe(false);
    expect(isTaskDueValue("2027-02-31T12:00Z")).toBe(false);
    expect(isTaskDueValue("2027-03-01T24:00Z")).toBe(false);
    expect(isTaskDueValue("soon")).toBe(false);
  });
});

describe("formatClock", () => {
  it("formats midnight, noon and afternoon in 12-hour and 24-hour modes", () => {
    expect(formatClock("00:00", "12h")).toBe("12:00 AM");
    expect(formatClock("12:00", "12h")).toBe("12:00 PM");
    expect(formatClock("15:30", "12h")).toBe("3:30 PM");
    expect(formatClock("00:00", "24h")).toBe("00:00");
    expect(formatClock("12:00", "24h")).toBe("12:00");
    expect(formatClock("15:30", "24h")).toBe("15:30");
  });

  it("follows the browser's language in auto mode", () => {
    expect(formatClock("15:30", "auto", "en-US")).toBe("3:30 PM");
    expect(formatClockShort("09:00", "auto", "en-US")).toBe("9 AM");
    expect(formatClockShort("09:00", "24h")).toBe("09:00");
    expect(formatClockShort("15:30", "24h")).toBe("15:30");
    expect(formatClockShort("09:00", "12h")).toBe("9:00 AM");
  });
});

describe("reminderFor", () => {
  it("keeps a future 9am reminder on an all-day task", () => {
    const r = reminderFor("2026-10-17", at("2026-10-16T10:00:00Z"), KHI);
    expect(r).toEqual({ at: at("2026-10-17T04:00:00Z"), deferred: false });
  });

  it("defers to an hour from now when 9am today has passed", () => {
    const now = at("2026-10-16T09:30:00Z"); // 14:30 in Karachi
    expect(reminderFor("2026-10-16", now, KHI)).toEqual({ at: at("2026-10-16T10:30:00Z"), deferred: true });
  });

  it("honours a typed time even when it has passed", () => {
    const r = reminderFor("2026-10-16T08:00:00.000Z", at("2026-10-16T11:00:00Z"), KHI);
    expect(r).toEqual({ at: at("2026-10-16T08:00:00Z"), deferred: false });
  });
});
