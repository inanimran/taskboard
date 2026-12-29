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
const base: QuickAddOptions = { tz: "UTC", now: NOW, boards, labels, defaultBoardId: "b-home", dates: true };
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
  it("reads only the priority, labels and board in a title, and leaves every other word", () => {
    const title = "Plan 2027 budget by friday 5pm, every monday, p1 on dec 24";
    const parsed = parse(`${title} !high #bills +HOME`, { dates: false });
    expect(parsed).toMatchObject({ title, priority: "high", labelNames: ["bills"], boardKey: "HOME" });
    expect(parsed.due).toBeUndefined();
    expect(parsed.recurrence).toBeUndefined();
    expect(parse("Read \\!high signs !low", { dates: false })).toMatchObject({
      title: "Read !high signs",
      priority: "low",
    });
  });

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

  it("reports a typed board that is archived, and leaves every other plus alone", () => {
    const archivedBoards = [{ id: "b-old", key: "OLD", name: "Website 2019" }];
    const old = parse("Crash +old !high", { archivedBoards });
    expect(old).toMatchObject({ title: "Crash", priority: "high", archivedBoard: { id: "b-old" } });
    expect(old.boardId).toBeUndefined();
    expect(parse("Crash +website 2019", { archivedBoards }).boardKey).toBe("WEB");
    for (const title of ["Party of 5 +1", "C++ +unknown", "Crash +older"]) {
      expect(parse(title, { archivedBoards })).toMatchObject({ title, archivedBoard: undefined });
    }
    // Not loaded: nobody knows of the archived board, so the word is part of the title.
    expect(parse("Crash +old").title).toBe("Crash +old");
    expect(parse("Crash +old", { archivedBoards, lockedBoardId: "b-home" }).title).toBe("Crash +old");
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
      title: "Review every other",
      recurrence: undefined,
      due: "2026-12-28",
    });
    expect(parse("Review every monday and friday")).toMatchObject({
      title: "Review every and friday",
      recurrence: undefined,
      due: "2026-12-28",
    });
    expect(parse("every monday, friday")).toMatchObject({
      title: "every , friday",
      recurrence: undefined,
      due: "2026-12-28",
    });
    expect(parse("every mon 9am and fri")).toMatchObject({
      title: "every and fri",
      recurrence: undefined,
      due: "2026-12-28T09:00:00.000Z",
    });
    expect(parse("every monday and friday")).toMatchObject({
      title: "every and friday",
      recurrence: undefined,
      due: "2026-12-28",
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

  it("parses only the first token of a single-value family", () => {
    const r = parse("Move today tomorrow !low !high");
    expect(r.due).toBe("2026-12-22");
    expect(r.priority).toBe("low");
    expect(r.title).toBe("Move tomorrow !high");
  });
});

describe("quick add assignees", () => {
  const users = [
    { id: "u-alice", username: "alice" },
    { id: "u-bob", username: "bob" },
  ];
  const withUsers = (text: string, extra: Partial<QuickAddOptions> = {}) =>
    parse(text, { users, currentUserId: "u-alice", ...extra });

  it("reads @name and @me when there is more than one account", () => {
    expect(withUsers("Fix login @alice !high")).toMatchObject({
      title: "Fix login",
      assigneeId: "u-alice",
      assigneeName: "you",
      priority: "high",
    });
    expect(withUsers("Fix login @bob tomorrow")).toMatchObject({
      title: "Fix login",
      due: "2026-12-23",
      assigneeId: "u-bob",
      assigneeName: "bob",
    });
    expect(withUsers("Call mum @ME")).toMatchObject({
      title: "Call mum",
      assigneeId: "u-alice",
      assigneeName: "you",
    });
  });

  it("leaves unknown @words and emails in the title", () => {
    expect(withUsers("Ping @carol about it")).toMatchObject({ title: "Ping @carol about it" });
    expect(withUsers("Ping @carol about it").assigneeId).toBeUndefined();
    expect(withUsers("Mail a@b.com")).toMatchObject({ title: "Mail a@b.com" });
    expect(withUsers("Mail a@b.com").assigneeId).toBeUndefined();
  });

  it("keeps escaped @names in the title and takes only the first person", () => {
    expect(withUsers("Ping \\@bob")).toMatchObject({ title: "Ping @bob" });
    expect(withUsers("Ping \\@bob").assigneeId).toBeUndefined();
    const two = withUsers("Ping @bob @alice");
    expect(two.assigneeId).toBe("u-bob");
    expect(two.title).toBe("Ping @alice");
  });

  it("ignores @names while only one account exists", () => {
    const single = parse("Ping @alice", { users: users.slice(0, 1), currentUserId: "u-alice" });
    expect(single.title).toBe("Ping @alice");
    expect(single.assigneeId).toBeUndefined();
  });

  it("still reads @me when two accounts exist but the other is turned off", () => {
    const onlyMe = parse("Ping @me", {
      users: users.slice(0, 1),
      multiUser: true,
      currentUserId: "u-alice",
    });
    expect(onlyMe).toMatchObject({ title: "Ping", assigneeId: "u-alice", assigneeName: "you" });
    const turnedOff = parse("Ping @bob", {
      users: users.slice(0, 1),
      multiUser: true,
      currentUserId: "u-alice",
    });
    expect(turnedOff.title).toBe("Ping @bob");
    expect(turnedOff.assigneeId).toBeUndefined();
  });

  it("ends an @name at punctuation only before whitespace or the end", () => {
    expect(withUsers("Ping @bob. now")).toMatchObject({
      title: "Ping . now",
      assigneeId: "u-bob",
    });
    expect(withUsers("Ping @bob, now")).toMatchObject({ title: "Ping , now", assigneeId: "u-bob" });
    expect(withUsers("Ping @bob.")).toMatchObject({ title: "Ping .", assigneeId: "u-bob" });
    const nearMiss = withUsers("ping @bob.jones now");
    expect(nearMiss.assigneeId).toBeUndefined();
    expect(nearMiss.title).toBe("ping @bob.jones now");
  });

  it("picks the longest matching @name", () => {
    const named = [
      ...users,
      { id: "u-bob-jones", username: "bob.jones" },
      { id: "u-bobby", username: "bobby" },
    ];
    const parsed = parse("ping @bob.jones now", {
      users: named,
      currentUserId: "u-alice",
      multiUser: true,
    });
    expect(parsed).toMatchObject({ title: "ping now", assigneeId: "u-bob-jones", assigneeName: "bob.jones" });
    const longer = parse("ping @bobby now", { users: named, currentUserId: "u-alice" });
    expect(longer).toMatchObject({ title: "ping now", assigneeId: "u-bobby", assigneeName: "bobby" });
  });
});
