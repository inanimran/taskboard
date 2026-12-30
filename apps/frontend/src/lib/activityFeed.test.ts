import type { ActivityFeedEntry } from "@taskboard/client";
import { expect, it } from "vitest";
import { appendPage, type Feed, feedRows, holdBack, mergeNewest, seenTarget } from "./activityFeed";

/** An entry named after its events, newest first: "b2 b1". `at` counts minutes from 10:00 UTC. */
const entry = (events: string, at: number, by = "agent", title = "Report") =>
  ({
    id: events.split(" ")[0],
    task: { id: "t1", identifier: "A-1", title, boardId: "b", boardName: "Board", deleted: false },
    actorKind: by,
    at: new Date(Date.UTC(2026, 11, 22, 10, at)).toISOString(),
    events: events.split(" ").map((id) => ({ id })),
  }) as unknown as ActivityFeedEntry;
const feed = (nextCursor: string | null, ...entries: ActivityFeedEntry[]): Feed => ({ entries, nextCursor });
const ids = (entries: ActivityFeedEntry[] | undefined) => entries?.map((e) => e.id);
const at = (minute: number) => entry("x", minute).at;

it("puts a refreshed first page on top of the loaded pages", () => {
  const [b, a] = [entry("b1", 2), entry("a1", 1)];
  const loaded = feed("older", b, a);
  const merged = mergeNewest(loaded, feed("next", entry("c1", 4), entry("b2 b1", 3, "agent", "Renamed")));
  expect(ids(merged?.entries)).toEqual(["c1", "b2", "a1"]);
  expect(merged?.nextCursor).toBe("older");
  expect(merged?.entries.map((e) => e.task.title)).toEqual(["Report", "Renamed", "Renamed"]);
  expect(mergeNewest(loaded, feed("next", entry("b1", 2)))?.entries).toEqual([b, a]);
  expect(mergeNewest(loaded, feed("next", entry("b1", 2)))?.entries[0]).toBe(b);
});

it("asks for more when changes are missing in between", () => {
  expect(mergeNewest(feed("older", entry("a1", 1)), feed("next", entry("z1", 9)))).toBeUndefined();
});

it("drops a page that arrives after the feed started over", () => {
  const current = feed("new", entry("z1", 9));
  expect(appendPage(current, "old", feed(null, entry("a1", 1)))).toBe(current);
});

it("leaves out what a page repeats", () => {
  const repeated = feed("next", entry("c1", 2), entry("b2 b1", 2), entry("a1", 2));
  const { entries, nextCursor } = appendPage(feed("old", entry("c1", 2), entry("b2", 2)), "old", repeated);
  expect(entries.map((e) => [e.id, e.events.map(({ id }) => id)])).toEqual([
    ["c1", ["c1"]],
    ["b2", ["b2"]],
    ["b1", ["b1"]],
    ["a1", ["a1"]],
  ]);
  expect(nextCursor).toBe("next");
});

it("holds new entries back and still appends older ones", () => {
  const held = [entry("b1", 2)];
  const { shown, waiting } = holdBack(held, [entry("c1", 4), entry("b2 b1", 3), entry("a1", 1)]);
  expect(ids(shown)).toEqual(["b1", "a1"]);
  expect(waiting).toBe(2);
});

it("groups by day in the owner's time zone, with a divider below the last new entry", () => {
  const entries = [entry("d", 90), entry("c", 70, "owner"), entry("b", 61), entry("a", 5)];
  // Midnight in Auckland is 11:00 UTC.
  const outline = (since: number | null) =>
    feedRows(entries, "Pacific/Auckland", since === null ? null : at(since)).map(({ key }) => key);
  expect(outline(null)).toEqual(["2026-12-23", "d", "c", "b", "2026-12-22", "a"]);
  expect(outline(65)).toEqual(["2026-12-23", "d", "new", "c", "b", "2026-12-22", "a"]);
  expect(outline(20)).toEqual(["2026-12-23", "d", "c", "b", "new", "2026-12-22", "a"]);
  expect(outline(0)).not.toContain("new");
});

it("only moves the seen marker over changes that were all on screen", () => {
  const entries = [entry("d", 4), entry("c", 3), entry("b", 2, "owner"), entry("a", 1)];
  const target = (first: number, last: number, marker = 1, complete = false) =>
    seenTarget(entries, at(marker), { first, last }, complete);
  expect(target(0, 0)).toBeNull();
  expect(target(0, 1)).toBe("d");
  expect(target(1, 3)).toBe("c");
  // Older unseen changes may not even be loaded.
  expect(target(0, 3, 0)).toBeNull();
  expect(target(0, 3, 0, true)).toBe("d");
});
