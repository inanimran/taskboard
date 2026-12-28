import { describe, expect, it } from "vitest";
import {
  nextDue,
  normalizeTaskDue,
  parseRecurrence,
  recurrenceDayFor,
  reminderInstant,
  shiftDue,
} from "./recurrence";

const KHI = "Asia/Karachi";
const NY = "America/New_York";
const at = (iso: string) => new Date(iso);

describe("parseRecurrence", () => {
  it("parses and normalises the accepted rules", () => {
    expect(parseRecurrence(" Weekdays ")).toBe("weekdays");
    expect(parseRecurrence("daily")).toBe("daily");
    expect(parseRecurrence("weekly")).toBe("weekly");
    expect(parseRecurrence("monthly")).toBe("monthly");
    expect(parseRecurrence("yearly")).toBe("yearly");
    expect(parseRecurrence("every 1 days")).toBe("daily");
    expect(parseRecurrence("Every 1 Weeks")).toBe("weekly");
    expect(parseRecurrence("EVERY  2 weeks")).toBe("every 2 weeks");
    expect(parseRecurrence("every 3 days")).toBe("every 3 days");
    expect(parseRecurrence("")).toBe("");
    expect(parseRecurrence(null)).toBe("");
  });

  it("refuses rules outside the accepted vocabulary", () => {
    expect(() => parseRecurrence("hourly")).toThrow(/recurrence/i);
    expect(() => parseRecurrence("every 0 days")).toThrow(/recurrence/i);
    expect(() => parseRecurrence("every 366 days")).toThrow(/recurrence/i);
    expect(() => parseRecurrence("every 1 month")).toThrow(/recurrence/i);
  });
});

describe("nextDue", () => {
  const now = at("2026-10-30T10:00:00Z");

  it("computes the next occurrence for every rule, including month clamping and skipping the backlog", () => {
    expect(nextDue("daily", "2026-11-05", 0, now, "UTC")).toBe("2026-11-06");
    expect(nextDue("daily", "2026-10-30", 0, now, "UTC")).toBe("2026-10-31");
    expect(nextDue("weekdays", "2026-11-06", 0, now, "UTC")).toBe("2026-11-09");
    expect(nextDue("weekly", "2026-11-02", 0, now, "UTC")).toBe("2026-11-09");
    expect(nextDue("every 3 days", "2026-11-02", 0, now, "UTC")).toBe("2026-11-05");
    expect(nextDue("every 2 weeks", "2026-11-02", 0, now, "UTC")).toBe("2026-11-16");
    expect(nextDue("monthly", "2027-01-31", 31, now, "UTC")).toBe("2027-02-28");
    expect(nextDue("monthly", "2027-02-28", 31, now, "UTC")).toBe("2027-03-31");
    expect(nextDue("yearly", "2028-02-29", 29, now, "UTC")).toBe("2029-02-28");
    expect(nextDue("daily", "2026-10-01", 0, now, "UTC")).toBe("2026-10-31");
    expect(nextDue("weekly", "2026-10-02", 0, now, "UTC")).toBe("2026-11-06");
    expect(nextDue("monthly", "2026-01-31", 31, now, "UTC")).toBe("2026-10-31");
  });

  it("does not drift after a clamped month end", () => {
    const jan = nextDue("monthly", "2027-01-31", 31, at("2027-01-31T10:00:00Z"), "UTC");
    expect(jan).toBe("2027-02-28");
    const feb = nextDue("monthly", jan, 31, at("2027-02-28T10:00:00Z"), "UTC");
    expect(feb).toBe("2027-03-31");
    const mar = nextDue("monthly", feb, 31, at("2027-03-31T10:00:00Z"), "UTC");
    expect(mar).toBe("2027-04-30");
  });

  it("uses the workspace zone for tomorrow", () => {
    // 22:00Z on 20 Nov is 03:00 on the 21st locally, so tomorrow for a task due the 20th is the 22nd.
    expect(nextDue("daily", "2026-11-20", 0, at("2026-11-20T22:00:00Z"), KHI)).toBe("2026-11-22");
  });

  it("steps a timed recurrence on the local wall clock across spring-forward", () => {
    // 09:15 EST on 13 Mar; the next occurrence is 09:15 EDT on the 14th, not the same UTC instant.
    expect(nextDue("daily", "2027-03-13T14:15:00.000Z", 0, at("2027-03-13T20:00:00Z"), NY)).toBe(
      "2027-03-14T13:15:00.000Z",
    );
  });

  it("fires a spring-forward gap at the first existing instant and keeps the intended clock", () => {
    // 02:30 EST on 13 Mar 2027. The 14th has no 02:30 (the clock jumps 02:00 -> 03:00), so that
    // occurrence fires at 03:30; the following occurrences return to 02:30.
    const gap = nextDue("daily", "2027-03-13T07:30:00.000Z", 0, at("2027-03-13T12:00:00Z"), NY);
    expect(gap).toBe("2027-03-14T07:30:00.000Z"); // 03:30 EDT, the first instant on/after 02:30
    expect(nextDue("daily", gap, 0, at("2027-03-14T12:00:00Z"), NY, "02:30")).toBe(
      "2027-03-15T06:30:00.000Z",
    );
  });

  it("keeps the earlier instant on a fall-back day and returns to standard time the next day", () => {
    // New York falls back on 2026-11-01 at 02:00 -> 01:00: 01:30 happens twice, so the earlier (EDT) wins.
    const due = "2026-10-31T05:30:00.000Z"; // 01:30 EDT on 31 Oct
    const fallBack = nextDue("daily", due, 0, at("2026-10-31T12:00:00Z"), NY);
    expect(fallBack).toBe("2026-11-01T05:30:00.000Z"); // 01:30 EDT, the first 01:30
    expect(nextDue("daily", fallBack, 0, at("2026-11-01T12:00:00Z"), NY)).toBe("2026-11-02T06:30:00.000Z");
  });

  it("keeps the local monthly day for a late-evening timed task", () => {
    // 23:30 local on 31 Dec is 04:30Z on 1 Jan: the monthly day is the local 31st, not the UTC 1st.
    expect(recurrenceDayFor("monthly", "", "2027-01-01T04:30:00.000Z", "", null, NY)).toBe(31);
    const next = nextDue("monthly", "2027-01-01T04:30:00.000Z", 31, at("2027-01-01T00:00:00Z"), NY);
    expect(next).toBe("2027-02-01T04:30:00.000Z");
  });
});

describe("recurrenceDayFor", () => {
  it("keeps an intended day across a clamped month when the due day is resaved", () => {
    expect(recurrenceDayFor("monthly", "monthly", "2027-02-28", "2027-02-28", 31, "UTC")).toBe(31);
    expect(recurrenceDayFor("yearly", "yearly", "2029-02-28", "2029-02-28", 29, "UTC")).toBe(29);
  });

  it("stores no intended day for other rules or a new month", () => {
    expect(recurrenceDayFor("weekly", "weekly", "2027-01-31", "2027-01-31", 31, "UTC")).toBeNull();
    expect(recurrenceDayFor("monthly", "", "2027-01-31", "", null, "UTC")).toBe(31);
    expect(recurrenceDayFor("monthly", "monthly", "2027-02-28", "2027-01-31", 31, "UTC")).toBe(28);
  });
});

describe("shiftDue", () => {
  it("shifts all-day values by calendar days", () => {
    expect(shiftDue("2026-10-31", 1, "UTC")).toBe("2026-11-01");
    expect(shiftDue("2026-03-01", -1, "UTC")).toBe("2026-02-28");
  });

  it("keeps the local wall clock of a timed value across DST", () => {
    expect(shiftDue("2027-03-13T14:00:00.000Z", 1, NY)).toBe("2027-03-14T13:00:00.000Z");
    expect(shiftDue("2026-10-31T13:00:00.000Z", 2, NY)).toBe("2026-11-02T14:00:00.000Z");
  });

  it("returns an empty string for unusable input", () => {
    expect(shiftDue("soon", 1, "UTC")).toBe("");
  });
});

describe("normalizeTaskDue", () => {
  it("clears empty values and keeps date-only values as all-day", () => {
    expect(normalizeTaskDue(null, KHI)).toEqual({ dueAt: null, dueHasTime: false });
    expect(normalizeTaskDue("", KHI)).toEqual({ dueAt: null, dueHasTime: false });
    expect(normalizeTaskDue("2026-10-16", KHI)).toEqual({ dueAt: "2026-10-16", dueHasTime: false });
  });

  it("reads naive local times in the workspace zone", () => {
    expect(normalizeTaskDue("2026-10-16T09:30", KHI)).toEqual({
      dueAt: "2026-10-16T04:30:00.000Z",
      dueHasTime: true,
    });
    expect(normalizeTaskDue("2026-10-16 09:30:45", KHI)).toEqual({
      dueAt: "2026-10-16T04:30:45.000Z",
      dueHasTime: true,
    });
  });

  it("keeps zoned inputs as exact instants", () => {
    expect(normalizeTaskDue("2026-10-16T09:30:00+05:00", "UTC")).toEqual({
      dueAt: "2026-10-16T04:30:00.000Z",
      dueHasTime: true,
    });
  });

  it("refuses impossible dates, times and garbage", () => {
    expect(() => normalizeTaskDue("2027-02-31", KHI)).toThrow(/valid due date/i);
    expect(() => normalizeTaskDue("2026-10-16T25:00", KHI)).toThrow(/valid due date/i);
    expect(() => normalizeTaskDue("soon", KHI)).toThrow(/valid due date/i);
    expect(() => normalizeTaskDue("0000-01-01", KHI)).toThrow(/valid due date/i);
    expect(() => normalizeTaskDue("0000-01-01T00:00:00Z", KHI)).toThrow(/valid due date/i);
    expect(() => normalizeTaskDue("0001-01-01T00:00:00+05:00", "UTC")).toThrow(/valid due date/i);
  });
});

describe("reminders", () => {
  it("uses 09:00 local for all-day tasks and the exact instant for timed tasks", () => {
    expect(reminderInstant("2026-10-17", 0, KHI)?.toISOString()).toBe("2026-10-17T04:00:00.000Z");
    expect(reminderInstant("2026-10-17", 30, KHI)?.toISOString()).toBe("2026-10-17T03:30:00.000Z");
    expect(reminderInstant("2026-10-17T10:00:00.000Z", 15, KHI)?.toISOString()).toBe(
      "2026-10-17T09:45:00.000Z",
    );
    expect(reminderInstant(null, 0, KHI)).toBeNull();
    expect(reminderInstant("2026-10-17", null, KHI)).toBeNull();
  });
});
