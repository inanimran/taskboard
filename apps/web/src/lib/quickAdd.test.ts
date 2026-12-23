import { describe, expect, it } from "vitest";
import { formatInputClock } from "./date";
import { parseQuickAdd, parseTimeText, type QuickAddOptions } from "./quickAdd";

// Tuesday 22 December 2026, 10:00 UTC.
const NOW = new Date("2026-12-22T10:00:00Z");
const boards = [
  { id: "b-home", key: "HOME", name: "Home" },
  { id: "b-web", key: "WEB", name: "Website" },
];
const labels = [
  { id: "l-bills", name: "bills", boardId: "b-home" },
  { id: "l-bug", name: "Bug", boardId: "b-web" },
  { id: "l-big", name: "big deal", boardId: "b-web" },
];
const base: QuickAddOptions = { tz: "UTC", now: NOW, boards, labels, defaultBoardId: "b-home" };
const parse = (text: string, options: Partial<QuickAddOptions> = {}) =>
  parseQuickAdd(text, { ...base, ...options });

describe("parseTimeText", () => {
  it("parses 12- and 24-hour spellings", () => {
    expect(parseTimeText("3pm")).toBe("15:00");
    expect(parseTimeText("3:30 pm")).toBe("15:30");
    expect(parseTimeText("15:30")).toBe("15:30");
    expect(parseTimeText("1530")).toBe("15:30");
    expect(parseTimeText("12am")).toBe("00:00");
    expect(parseTimeText("12pm")).toBe("12:00");
    expect(parseTimeText("at 9:15am")).toBe("09:15");
    expect(parseTimeText("24:00")).toBeNull();
    expect(parseTimeText("13pm")).toBeNull();
    expect(parseTimeText("soon")).toBeNull();
  });

  it("accepts dot clocks and dotted meridiem only in the time field", () => {
    expect(parseTimeText("17.30")).toBeNull();
    expect(parseTimeText("17.30", { allowDot: true })).toBe("17:30");
    expect(parseTimeText("5:30 p.m.", { allowDot: true })).toBe("17:30");
    expect(parseTimeText("5:30 a.m.", { allowDot: true })).toBe("05:30");
    expect(parseTimeText("5.30 p.m.", { allowDot: true })).toBe("17:30");
    expect(parseTimeText("12 a.m.", { allowDot: true })).toBe("00:00");
  });
});

describe("formatInputClock", () => {
  it("always gives text the time field parses back across locales and settings", () => {
    for (const locale of ["da", "en-CA", "ko", "ar"]) {
      for (const format of ["auto", "12h", "24h"] as const) {
        for (const time of ["00:00", "05:30", "12:00", "17:30", "23:45"]) {
          const text = formatInputClock(time, format, locale);
          expect(parseTimeText(text)).toBe(time);
          expect(text).not.toContain(".");
        }
      }
    }
  });
});

describe("parseQuickAdd", () => {
  it("parses relative day words anywhere in the text", () => {
    expect(parse("today Call mum").due).toBe("2026-12-22");
    expect(parse("Call mum tod").due).toBe("2026-12-22");
    expect(parse("Call mum tomorrow").due).toBe("2026-12-23");
    expect(parse("Call mum tmr").due).toBe("2026-12-23");
    expect(parse("Plan next week").due).toBe("2026-12-28");
    expect(parse("Renew in 3 days").due).toBe("2026-12-25");
    expect(parse("Renew in 2 weeks").due).toBe("2027-01-05");
  });

  it("rolls weekday names to their next occurrence", () => {
    expect(parse("Standup wed").due).toBe("2026-12-23");
    expect(parse("Standup on Monday").due).toBe("2026-12-28");
    expect(parse("Brunch on sun")).toMatchObject({ title: "Brunch", due: "2026-12-27" });
    expect(parse("Brunch next sat").due).toBe("2026-12-26");
    expect(parse("Brunch sunday").due).toBe("2026-12-27");
    expect(parse("Saturday brunch").due).toBe("2026-12-26");
    // Today is Tuesday, so "tuesday" means next week.
    expect(parse("Standup tuesday").due).toBe("2026-12-29");
  });

  it("parses month-day dates, rolling past ones into next year", () => {
    expect(parse("Gifts dec 24").due).toBe("2026-12-24");
    expect(parse("Gifts 24 dec").due).toBe("2026-12-24");
    expect(parse("Taxes jan 5th").due).toBe("2027-01-05");
    expect(parse("Old dec 1").due).toBe("2027-12-01");
    expect(parse("Launch 2027-01-05").due).toBe("2027-01-05");
    expect(parse("Nope feb 30").due).toBeUndefined();
  });

  it("combines a date and a time into an instant in the workspace zone", () => {
    const r = parse("Pay rent tomorrow at 5pm", { tz: "Europe/Berlin" });
    expect(r.due).toBe("2026-12-23T16:00:00.000Z");
    expect(r.title).toBe("Pay rent");
    expect(parse("Sync dec 24 17:30").due).toBe("2026-12-24T17:30:00.000Z");
  });

  it("puts a time alone today, or tomorrow once it has passed", () => {
    expect(parse("Gym 5pm").due).toBe("2026-12-22T17:00:00.000Z");
    expect(parse("Gym 9am").due).toBe("2026-12-23T09:00:00.000Z");
    expect(parse("Gym at 11:00").due).toBe("2026-12-22T11:00:00.000Z");
    expect(parse("Gym at 11am")).toMatchObject({ title: "Gym", due: "2026-12-22T11:00:00.000Z" });
  });

  it("uses the workspace day near midnight in a non-UTC zone", () => {
    // 23:30 on Tuesday 22 December in New York is already Wednesday in UTC.
    const now = new Date("2026-12-23T04:30:00Z");
    const tz = "America/New_York";
    expect(parse("Bins today", { now, tz }).due).toBe("2026-12-22");
    expect(parse("Bins tomorrow", { now, tz }).due).toBe("2026-12-23");
    expect(parse("Bins 9am", { now, tz }).due).toBe("2026-12-23T14:00:00.000Z");
  });

  it("parses priorities", () => {
    expect(parse("Fix !high").priority).toBe("high");
    expect(parse("Fix !h").priority).toBe("high");
    expect(parse("Fix !low").priority).toBe("low");
    expect(parse("Fix !n").priority).toBe("normal");
    expect(parse("Fix p1").priority).toBe("high");
    expect(parse("Fix p3").priority).toBe("low");
    expect(parse("Fix p2p sync").priority).toBeUndefined();
    expect(parse("!high Fix").priority).toBe("high");
    expect(parse("tomorrow p1 Fix").priority).toBe("high");
    expect(parse(" P1 outage review")).toMatchObject({ title: "P1 outage review", priority: undefined });
    expect(parse("p1 outage p2")).toMatchObject({ title: "p1 outage", priority: "normal" });
  });

  it("matches labels of the target board case-insensitively and keeps unknown ones in the title", () => {
    const r = parse("Pay #BILLS #rent");
    expect(r.labelIds).toEqual(["l-bills"]);
    expect(r.labelNames).toEqual(["bills"]);
    expect(r.title).toBe("Pay #rent");
    expect(r.unknownLabels).toEqual([{ name: "rent", start: 11, end: 16 }]);
    // "Bug" lives on WEB, not on the default HOME board.
    expect(parse("Crash #bug").labelIds).toEqual([]);
    expect(parse("Issue #123").unknownLabels).toEqual([]);
  });

  it("parses the board by key or name and matches that board's labels, multi-word ones included", () => {
    const r = parse("Crash #bug #big deal +website");
    expect(r.boardId).toBe("b-web");
    expect(r.boardKey).toBe("WEB");
    expect(r.labelIds).toEqual(["l-bug", "l-big"]);
    expect(r.title).toBe("Crash");
    expect(parse("Crash +web").boardKey).toBe("WEB");
    expect(parse("C++ +unknown").title).toBe("C++ +unknown");
  });

  it("ignores a typed board when the board is locked", () => {
    const r = parse("Fix +WEB #bills", { lockedBoardId: "b-home" });
    expect(r.boardIgnored).toBe(true);
    expect(r.boardId).toBeUndefined();
    expect(r.labelIds).toEqual(["l-bills"]);
    expect(r.title).toBe("Fix");
  });

  it("normalises recurrence and implies a due date of today", () => {
    expect(parse("Water plants every day").recurrence).toBe("daily");
    expect(parse("Standup every weekday").recurrence).toBe("weekdays");
    expect(parse("Review every week").recurrence).toBe("weekly");
    expect(parse("Rent every month").recurrence).toBe("monthly");
    expect(parse("Birthday every year").recurrence).toBe("yearly");
    expect(parse("Sprint every 2 weeks").recurrence).toBe("every 2 weeks");
    expect(parse("Meds every 3 days").recurrence).toBe("every 3 days");
    expect(parse("Meds every 1 week").recurrence).toBe("weekly");
    expect(parse("Rent every month").due).toBe("2026-12-22");
    expect(parse("Rent every month jan 1").due).toBe("2027-01-01");
  });

  it("parses every weekday as a weekly recurrence due on the next such weekday", () => {
    expect(parse("Weekly review every monday 10am")).toMatchObject({
      title: "Weekly review",
      recurrence: "weekly",
      due: "2026-12-28T10:00:00.000Z",
    });
    expect(parse("Weekly review every monday 10am").tokens.map((t) => [t.kind, t.text])).toEqual([
      ["recurrence", "every monday"],
      ["time", "10am"],
    ]);
    expect(parse("Standup every mon at 10:00")).toMatchObject({
      title: "Standup",
      recurrence: "weekly",
      due: "2026-12-28T10:00:00.000Z",
    });
    expect(parse("Every Tues")).toMatchObject({
      title: "",
      recurrence: "weekly",
      due: "2026-12-29",
    });
    expect(parse("Every tuesday")).toMatchObject({
      title: "",
      recurrence: "weekly",
      due: "2026-12-29",
    });
    expect(parse("Meds every sun")).toMatchObject({ title: "Meds", due: "2026-12-27" });
    expect(parse("Review every monday tomorrow")).toMatchObject({
      title: "Review",
      recurrence: "weekly",
      due: "2026-12-23",
    });
  });

  it("leaves unsupported every phrases as they were", () => {
    expect(parse("Standup every weekday")).toMatchObject({
      title: "Standup",
      recurrence: "weekdays",
      due: "2026-12-22",
    });
    expect(parse("Review every other monday")).toMatchObject({
      title: "Review every other monday",
      recurrence: undefined,
      due: undefined,
    });
    expect(parse("Review every monday and friday")).toMatchObject({
      title: "Review every monday and friday",
      recurrence: undefined,
      due: undefined,
    });
    expect(parse("every monday, friday")).toMatchObject({
      title: "every monday, friday",
      recurrence: undefined,
      due: undefined,
    });
    expect(parse("every mon 9am and fri")).toMatchObject({
      title: "every mon 9am and fri",
      recurrence: undefined,
      due: undefined,
    });
    expect(parse("every monday and friday")).toMatchObject({
      title: "every monday and friday",
      recurrence: undefined,
      due: undefined,
    });
    expect(parse("Check every sunday paper")).toMatchObject({
      title: "Check paper",
      recurrence: "weekly",
      due: "2026-12-27",
    });
  });

  it("parses every family at once and cleans up the title", () => {
    const r = parse("Pay  rent tomorrow 9am !high #bills +HOME every month");
    expect(r).toMatchObject({
      title: "Pay rent",
      due: "2026-12-23T09:00:00.000Z",
      priority: "high",
      labelIds: ["l-bills"],
      boardKey: "HOME",
      recurrence: "monthly",
    });
    expect(r.tokens.map((t) => [t.kind, t.text])).toEqual([
      ["date", "tomorrow"],
      ["time", "9am"],
      ["priority", "!high"],
      ["label", "#bills"],
      ["board", "+HOME"],
      ["recurrence", "every month"],
    ]);
  });

  it("keeps escaped tokens literal and drops the backslash", () => {
    const r = parse("Watch \\tomorrow never dies today \\#bills");
    expect(r.title).toBe("Watch tomorrow never dies #bills");
    expect(r.due).toBe("2026-12-22");
    expect(r.labelIds).toEqual([]);
  });

  it("does not read dotted clocks like a version number as a time", () => {
    expect(parse("Update to version 1.30")).toMatchObject({
      title: "Update to version 1.30",
      due: undefined,
      tokens: [],
    });
    expect(parse("Fix 17.30")).toMatchObject({ title: "Fix 17.30", due: undefined, tokens: [] });
  });

  it("leaves ambiguous words alone", () => {
    expect(parse("Call May")).toMatchObject({ title: "Call May", due: undefined });
    expect(parse("Buy 2 apples")).toMatchObject({ title: "Buy 2 apples", due: undefined });
    expect(parse("Meeting at the office")).toMatchObject({ title: "Meeting at the office", due: undefined });
    expect(parse("Monitor the sunset").tokens).toEqual([]);
    for (const title of ["Buy sun cream", "Fix sat nav", "Look at 5 flats", "Meet at 5"]) {
      expect(parse(title)).toMatchObject({ title, due: undefined, tokens: [] });
    }
  });

  it("reads a bare four-digit number as a time only with at or right after a date or recurrence", () => {
    for (const title of [
      "Plan 2027 budget",
      "Read 2001 A Space Odyssey",
      "Pay 1200 to Ali",
      "Room 1015 booking",
      "Meeting 1530",
    ]) {
      expect(parse(title)).toMatchObject({ title, due: undefined, tokens: [] });
    }
    expect(parse("Pay 1200 tomorrow")).toMatchObject({ title: "Pay 1200", due: "2026-12-23" });
    expect(parse("Meeting at 1530")).toMatchObject({ title: "Meeting", due: "2026-12-22T15:30:00.000Z" });
    expect(parse("Meeting tomorrow 1530")).toMatchObject({
      title: "Meeting",
      due: "2026-12-23T15:30:00.000Z",
    });
    expect(parse("Meeting tomorrow, 1530")).toMatchObject({
      title: "Meeting",
      due: "2026-12-23T15:30:00.000Z",
    });
    expect(parse("Flight 2027-01-03 0530")).toMatchObject({
      title: "Flight",
      due: "2027-01-03T05:30:00.000Z",
    });
    expect(parse("Gym every day 0900")).toMatchObject({
      title: "Gym",
      recurrence: "daily",
      due: "2026-12-23T09:00:00.000Z",
    });
  });

  it("parses day after tomorrow as one date token", () => {
    expect(parse("Visit Sara the day after tomorrow")).toMatchObject({
      title: "Visit Sara",
      due: "2026-12-24",
      tokens: [{ kind: "date", text: "the day after tomorrow", start: 11, end: 33 }],
    });
    expect(parse("day after tomorrow dentist")).toMatchObject({
      title: "dentist",
      due: "2026-12-24",
      tokens: [{ kind: "date", text: "day after tomorrow" }],
    });
  });

  it("gives leading words to their date or time token", () => {
    expect(parse("Submit report by friday 5pm")).toMatchObject({
      title: "Submit report",
      due: "2026-12-25T17:00:00.000Z",
      tokens: [
        { kind: "date", text: "by friday" },
        { kind: "time", text: "5pm" },
      ],
    });
    expect(parse("Finish slides due tomorrow")).toMatchObject({ title: "Finish slides", due: "2026-12-23" });
    expect(parse("Call mum this friday")).toMatchObject({ title: "Call mum", due: "2026-12-25" });
    expect(parse("Send by 5pm")).toMatchObject({ title: "Send", due: "2026-12-22T17:00:00.000Z" });
    expect(parse("Renew passport before jan 15")).toMatchObject({
      title: "Renew passport",
      due: "2027-01-15",
    });
    expect(parse("Buy food for tomorrow")).toMatchObject({ title: "Buy food", due: "2026-12-23" });
    expect(parse("Buy food for tomorrow 5pm")).toMatchObject({
      title: "Buy food",
      due: "2026-12-23T17:00:00.000Z",
    });
    expect(parse("Book table for friday dinner")).toMatchObject({
      title: "Book table for dinner",
      tokens: [{ kind: "date", text: "friday" }],
    });
    expect(parse("Send by email")).toMatchObject({ title: "Send by email", due: undefined, tokens: [] });
    expect(parse("Is it due tomorrow?")).toMatchObject({
      title: "Is it due?",
      due: "2026-12-23",
      tokens: [{ kind: "date", text: "tomorrow" }],
    });
    expect(parse("\\by friday")).toMatchObject({ title: "by friday", due: undefined, tokens: [] });
  });

  it("removes punctuation left behind by a cut token only", () => {
    expect(parse("tomorrow 5pm: call Ali")).toMatchObject({
      title: "call Ali",
      due: "2026-12-23T17:00:00.000Z",
    });
    expect(parse("Call Ali tomorrow, 5pm")).toMatchObject({
      title: "Call Ali",
      due: "2026-12-23T17:00:00.000Z",
    });
    expect(parse("Buy milk, eggs, tomorrow")).toMatchObject({ title: "Buy milk, eggs", due: "2026-12-23" });
    expect(parse("call #bills, tomorrow")).toMatchObject({ title: "call", labelIds: ["l-bills"] });
    expect(parse("Call mum tomorrow!")).toMatchObject({ title: "Call mum!", due: "2026-12-23" });
    expect(parse("Is mum here tomorrow?")).toMatchObject({ title: "Is mum here?", due: "2026-12-23" });
    expect(parse("Q&A - tomorrow")).toMatchObject({ title: "Q&A -", due: "2026-12-23" });
    expect(parse("C++ tomorrow")).toMatchObject({ title: "C++", due: "2026-12-23" });
    expect(parse("Meet 🎂 tomorrow")).toMatchObject({ title: "Meet 🎂", due: "2026-12-23" });
  });

  it("keeps ranges and lists whole and takes no date or time from them", () => {
    for (const title of [
      "Meeting 3pm to 4pm",
      "Meeting from 3pm to 4pm",
      "Meeting 3pm - 4pm",
      "Work mon to fri",
      "Trip 24 dec - 28 dec",
      "from dec 24 to dec 28",
      "Work monday and tuesday",
      "Class every monday and wednesday",
      "Review every 3 months",
    ]) {
      expect(parse(title)).toMatchObject({ title, due: undefined, recurrence: undefined, tokens: [] });
    }
    expect(parse("Meeting 3pm to 4pm tomorrow")).toMatchObject({
      title: "Meeting 3pm to 4pm",
      due: "2026-12-23",
      tokens: [{ kind: "date", text: "tomorrow" }],
    });
    expect(parse("Call Ali friday and Sam")).toMatchObject({
      title: "Call Ali and Sam",
      due: "2026-12-25",
    });
  });

  it("treats Black Friday and Good Friday as names", () => {
    expect(parse("Black Friday sale plan")).toMatchObject({
      title: "Black Friday sale plan",
      due: undefined,
      tokens: [],
    });
    expect(parse("Good Friday plans")).toMatchObject({
      title: "Good Friday plans",
      due: undefined,
      tokens: [],
    });
    expect(parse("Black Friday tomorrow")).toMatchObject({ title: "Black Friday", due: "2026-12-23" });
  });

  it("parses only the first token of a single-value family", () => {
    const r = parse("Move today tomorrow !low !high");
    expect(r.due).toBe("2026-12-22");
    expect(r.priority).toBe("low");
    expect(r.title).toBe("Move tomorrow !high");
  });
});
