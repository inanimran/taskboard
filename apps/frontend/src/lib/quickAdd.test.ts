import { describe, expect, it } from "vitest";
import { formatInputClock } from "./date";
import { duePhrases, movePlain, parseQuickAdd, parseTimeText, type QuickAddOptions } from "./quickAdd";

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

describe("dates at the end of a title", () => {
  const end = (text: string, options: Partial<QuickAddOptions> = {}) =>
    parse(text, { dates: "end", ...options });

  it.each([
    ["Pay rent tomorrow", "Pay rent", "2026-12-23"],
    ["Pay rent fri 5pm", "Pay rent", "2026-12-25T17:00:00.000Z"],
    ["Meeting tomorrow, 17:30", "Meeting", "2026-12-23T17:30:00.000Z"],
    ["Meeting tomorrow 1530", "Meeting", "2026-12-23T15:30:00.000Z"],
    ["Call Sam Friday", "Call Sam", "2026-12-25"],
    ["Call Sam 5pm on fri", "Call Sam", "2026-12-25T17:00:00.000Z"],
    ["Send the report by friday", "Send the report", "2026-12-25"],
    ["Pay rent due tomorrow at 5pm", "Pay rent", "2026-12-23T17:00:00.000Z"],
    ["Brunch on sunday", "Brunch", "2026-12-27"],
    ["Lunch, friday", "Lunch", "2026-12-25"],
    ["Do it the day after tomorrow", "Do it", "2026-12-24"],
    ["Call back in 3 days", "Call back", "2026-12-25"],
    ["Send the invoice next week", "Send the invoice", "2026-12-28"],
    ["Wrap the gifts dec 24", "Wrap the gifts", "2026-12-24"],
    ["Budget 2027 friday", "Budget 2027", "2026-12-25"],
    ["Pay invoice 2041 friday", "Pay invoice 2041", "2026-12-25"],
    ["Buy 5 apples tomorrow", "Buy 5 apples", "2026-12-23"],
    ["Pay 50 tomorrow", "Pay 50", "2026-12-23"],
    ["Pay $20 tomorrow", "Pay $20", "2026-12-23"],
    ["Call 555-1234 tomorrow", "Call 555-1234", "2026-12-23"],
    ["Call Sam at 19:00 tomorrow", "Call Sam", "2026-12-23T19:00:00.000Z"],
    ["Call Sam 7 am tomorrow", "Call Sam", "2026-12-23T07:00:00.000Z"],
    ["Order the 3 parts in stock friday", "Order the 3 parts in stock", "2026-12-25"],
    ["Fix the sun roof with Sam friday", "Fix the sun roof with Sam", "2026-12-25"],
    ["Ask May about the second draft friday", "Ask May about the second draft", "2026-12-25"],
    ["Take second dose 5pm", "Take second dose", "2026-12-22T17:00:00.000Z"],
    ["Pay #new rent !high tomorrow #bills #other", "Pay #new rent #other", "2026-12-23"],
  ])("reads the date of %s", (text, title, due) => {
    expect(end(text)).toMatchObject({ title, due });
  });

  it.each([
    ["Weekly review every monday", "Weekly review", "2026-12-28", "weekly"],
    ["Standup every weekday 9am", "Standup", "2026-12-23T09:00:00.000Z", "weekdays"],
    ["Water the plants every 3 days", "Water the plants", "2026-12-22", "every 3 days"],
  ])("reads the repeat of %s", (text, title, due, recurrence) => {
    expect(end(text)).toMatchObject({ title, due, recurrence });
  });

  it.each([
    "Read The Sun Also Rises",
    "Plan May launch",
    "Buy 5 apples",
    "Prepare Monday report",
    "Book flight for March conference",
    "Second review",
    "7 pm-tools ideas",
    "Tomorrow never dies",
    "Friday drinks",
    "Buy sun cream",
    "Dinner sat",
    "Study for SAT",
    "Fix the 12:00 bug",
    "March for Science",
    "Email Mar",
    // The words before need it.
    "Prepare slides for Monday",
    "Notes from today",
    "Move the meeting to friday",
    "Follow up after monday",
    "Sort the photos from last friday",
    "The report is due Friday",
    "Water the plants every other day",
    "Release notes: Monday",
    "Plan next week",
    "Celebrate 4 July",
    "What to do today",
    "Is the demo tomorrow?",
    "Write a post: What changed today",
    "Retro - what went wrong today",
    // Over already.
    "Update RFC 2026-01-10",
    "Read the notes of dec 1 2026",
    // Right before it stands what can be a part of when.
    "Call Sam at 7 tomorrow",
    "Call Sam tomorrow at 7",
    "Call Sam 7ish friday",
    "Call Sam seven friday",
    "Call Sam half past seven friday",
    "Call Sam 9.30 friday",
    "Call Sam 7-9pm friday",
    "Call Sam 7 a.m. friday",
    "Call Sam 5 5pm",
    "Call Sam early friday",
    "Call Sam end of friday",
    "Board meeting second tuesday",
    "Board meeting 2nd tuesday",
    "Board meeting every second tuesday",
    "Board meeting every other tuesday",
    "Board meeting last friday",
    "Read chapter 7 tomorrow",
    "Pay the rent quarterly friday",
    "Clean midweek friday",
    "Meeting fourteen friday",
    "Party twelfth friday",
    // Further back stands when.
    "Lunch next month with Sam 1pm",
    "Party in june with Bob 8pm",
    "Dinner on the 15th with Sam 7pm",
    "Trip in two weeks with Sam friday",
    "Trip in 3 weeks with Sam friday",
    "Meet Sam on the 3rd at the cafe friday",
    "Meet on sat with Sam 1pm",
    "Move the friday report tomorrow",
    "Coffee with May tomorrow",
    // Names.
    "Shop on Black Friday",
    "Dinner Easter Monday",
    "Read USA Today",
    "Watch The Day After Tomorrow",
    // More than one, or a stretch of time.
    "Gym mon, wed, fri",
    "Trip dec 24 - dec 27",
    "Trip dec 24-27",
    "Meeting 2pm to 3pm",
    "Meeting 9am or 10am",
    "Meet every monday and thursday",
    "Learn Rust in 30 days",
    "Around the World in 80 Days",
    // Numbers.
    "Read 1984",
    "Renew the plan 2027",
    "Practise John 3:16",
    "Fix it p1",
    // Nothing would be left.
    "tomorrow",
    "friday 5pm",
    "every monday",
  ])("leaves %s as it is", (title) => {
    expect(end(title)).toMatchObject({ title, due: undefined, recurrence: undefined, tokens: [] });
  });

  it("reads a backslash as before", () => {
    expect(end("Read \\tomorrow")).toMatchObject({ title: "Read tomorrow", due: undefined });
    expect(end("Sing \\friday tomorrow")).toMatchObject({ title: "Sing friday", due: "2026-12-23" });
  });

  it("puts a time or a repeat on the day the field stands for, and a typed date before it", () => {
    const on = (text: string) => end(text, { defaultDay: "2027-01-04" });
    expect(on("Call Sam").due).toBeUndefined();
    expect(on("Call Sam 9am").due).toBe("2027-01-04T09:00:00.000Z");
    expect(on("Call Sam every week").due).toBe("2027-01-04");
    expect(on("Call Sam every monday").due).toBe("2027-01-04");
    expect(on("Call Sam every tue").due).toBe("2027-01-05");
    expect(on("Call Sam tomorrow 9am").due).toBe("2026-12-23T09:00:00.000Z");
  });

  it.each([
    ["Dinner sat 7pm", "Dinner", "2026-12-26T19:00:00.000Z"],
    ["Brunch sun, 11am", "Brunch", "2026-12-27T11:00:00.000Z"],
    ["Dinner 7pm sat", "Dinner", "2026-12-26T19:00:00.000Z"],
    ["Hike sat morning 8am", "Hike", "2026-12-26T08:00:00.000Z"],
    ["Call Sam next fri 5pm", "Call Sam", "2026-12-25T17:00:00.000Z"],
    ["Call Sam tomorrow evening 6pm", "Call Sam", "2026-12-23T18:00:00.000Z"],
    ["Call Sam monday morning at 9am", "Call Sam", "2026-12-28T09:00:00.000Z"],
    ["Call Sam 3pm friday afternoon", "Call Sam", "2026-12-25T15:00:00.000Z"],
    ["Call Sam tonight 8pm", "Call Sam", "2026-12-22T20:00:00.000Z"],
    ["Call Sam this evening 6pm", "Call Sam", "2026-12-22T18:00:00.000Z"],
    ["Movie night fri 8pm", "Movie night", "2026-12-25T20:00:00.000Z"],
    ["Movie night 8pm", "Movie night", "2026-12-22T20:00:00.000Z"],
    ["Dinner 24 dec 6pm", "Dinner", "2026-12-24T18:00:00.000Z"],
    // Weekday and date go together: 24 December is a Thursday, 3 January a Sunday.
    ["Dinner thu, dec 24 6pm", "Dinner", "2026-12-24T18:00:00.000Z"],
    ["Brunch sun 3 jan", "Brunch", "2027-01-03"],
    ["Yoga every sat 9am", "Yoga", "2026-12-26T09:00:00.000Z"],
    ["Yoga every monday morning 9am", "Yoga", "2026-12-28T09:00:00.000Z"],
    ["Rent due every friday", "Rent", "2026-12-25"],
    ["Release 1.5 on friday", "Release 1.5", "2026-12-25"],
    ["Pay rent tomorrow!!", "Pay rent!!", "2026-12-23"],
    ["Pay rent tomorrow 5pm.", "Pay rent.", "2026-12-23T17:00:00.000Z"],
  ])("reads all of %s", (text, title, due) => {
    expect(end(text)).toMatchObject({ title, due });
  });

  it.each([
    // The part of the day would be lost, or does not go with the time.
    "Call Sam tomorrow evening",
    "Call Sam tonight",
    "Call Sam monday evening 6:30",
    "Call Sam in the evening 6pm",
    // Something about the day would be left out.
    "Yoga sat and sun 10am",
    "Yoga every sat, sun 10am",
    "Yoga mon-fri 9am",
    "Yoga mon/wed 9am",
    "Yoga mondays 9am",
    "Yoga every other day 9am",
    "Backup daily 2am",
    "Brunch sun 5 jan",
    "Dinner fri dec 24 6pm",
    "Dinner fri 3-5pm",
    "Dinner fri 3 - 5pm",
    "Dinner fri noon",
    "Dinner fri @ 5pm",
    "Meet friday with Sam 1pm",
    "Meet sat lunch 1pm",
    "Meet next month 1pm",
    "Meet this weekend 1pm",
    "Meet on the 24th 6pm",
    "Meet 24/12 6pm",
    "Meet feb 30 6pm",
    "Meet yesterday 6pm",
    "Christmas dinner 6pm",
    "Take the SAT 9am",
    "Take SAT 9am",
    "Review budget friday 2027",
    // Not dates.
    "Email Sam re Monday",
    "Notes re tomorrow",
    "Call Tod",
    "Pay rent tomorrow?",
  ])("leaves all of %s", (title) => {
    expect(end(title)).toMatchObject({ title, due: undefined, recurrence: undefined, tokens: [] });
  });

  it("does not take a day that has just passed for the one in a year", () => {
    const on = (now: string, text: string) => end(text, { now: new Date(`${now}T10:00:00Z`) });
    for (const [now, text] of [
      ["2026-12-30", "Call dec 29"],
      ["2027-01-05", "Call Sam 29 dec 5pm"],
      ["2026-12-30", "Call Sam nov 1"],
    ] as const) {
      expect(on(now, text)).toMatchObject({ title: text, due: undefined });
    }
    expect(on("2026-12-30", "Call Sam oct 30").due).toBe("2027-10-30");
    expect(on("2026-12-30", "Call Sam dec 29 2027").due).toBe("2027-12-29");
    expect(on("2026-12-30", "Call Sam jan 5").due).toBe("2027-01-05");
  });

  it("starts what repeats on weekdays on a weekday", () => {
    // A Saturday, and a Friday whose morning is over.
    const saturday = { now: new Date("2026-12-26T10:00:00Z") };
    const friday = { now: new Date("2026-12-25T10:00:00Z") };
    expect(end("Gym every weekday", saturday).due).toBe("2026-12-28");
    expect(end("Gym every weekday 7pm", saturday).due).toBe("2026-12-28T19:00:00.000Z");
    expect(end("Gym 6am every weekday", friday).due).toBe("2026-12-28T06:00:00.000Z");
  });

  it("reads sat and sun beside a time in a field that asks for a date, and no year as a time", () => {
    expect(parse("sat 7pm").due).toBe("2026-12-26T19:00:00.000Z");
    expect(parse("friday 2027").due).toBe("2026-12-25");
  });

  it("keeps a date plain until its words change", () => {
    const text = "Pay rent tomorrow, 5pm !high every day";
    const [first, repeat] = duePhrases(text, end(text));
    expect([first, repeat]).toEqual([
      { start: 9, end: 22 },
      { start: 29, end: 38 },
    ]);
    const plain = first ? [first] : [];
    const edited = (...edits: string[]) => {
      let [current, kept] = [text, plain];
      for (const next of edits) [current, kept] = [next, movePlain(current, next, kept)];
      return end(current, { plainDates: kept });
    };
    const phrase = "tomorrow, 5pm";
    expect(edited(`Pay rent ${phrase}`)).toMatchObject({ title: `Pay rent ${phrase}`, due: undefined });
    expect(edited(`Pay rent ${phrase} !high`, `Pay the rent ${phrase} !high`)).toMatchObject({
      title: `Pay the rent ${phrase}`,
    });
    expect(edited("Pay rent tomorrow, 6pm")).toMatchObject({ due: "2026-12-23T18:00:00.000Z" });
    expect(edited("Pay rent tomorrow, 5p", `Pay rent ${phrase}`)).toMatchObject({ title: "Pay rent" });
    expect(movePlain("Sing tomorrow", "Sing tomorrows", [{ start: 5, end: 13 }])).toEqual([]);
  });

  it("keeps only the one that was turned back plain, and nothing after it that needs it", () => {
    const sing = "Sing tomorrow";
    const then = (next: string) => end(next, { plainDates: movePlain(sing, next, [{ start: 5, end: 13 }]) });
    expect(then("Sing tomorrow, call dentist tomorrow")).toMatchObject({
      title: "Sing tomorrow, call dentist",
      due: "2026-12-23",
    });
    expect(then("Sing tomorrow 5pm")).toMatchObject({ title: "Sing tomorrow 5pm", due: undefined });
    expect(then("Sing tomorrow friday 5pm")).toMatchObject({
      title: "Sing tomorrow",
      due: "2026-12-25T17:00:00.000Z",
    });
  });
});
