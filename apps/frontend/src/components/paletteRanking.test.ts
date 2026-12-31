import { describe, expect, it } from "vitest";
import {
  boardMatchesQuery,
  boardTopRank,
  matchRanges,
  rankBoards,
  rankTask,
  rankTasks,
  themeToggleMatchesQuery,
  topBoards,
} from "./paletteRanking";

const task = (
  identifier: string,
  title: string,
  extra: Partial<{ status: "open" | "done"; updatedAt: string; labels: Array<{ name: string }> }> = {},
) => ({
  identifier,
  title,
  status: extra.status ?? ("open" as const),
  updatedAt: extra.updatedAt ?? "2026-01-01T00:00:00.000Z",
  labels: extra.labels ?? [],
});

describe("palette task ranking", () => {
  it("orders exact id, title start, word start and inside a word", () => {
    expect(rankTask(task("WEB-1", "Unrelated"), "web-1")).toBe(0);
    expect(rankTask(task("WEB-2", "Redesign the page"), "red")).toBe(1);
    expect(rankTask(task("WEB-3", "Back up the shared drive"), "red")).toBe(3);
    expect(rankTask(task("WEB-4", "Set up redirects"), "red")).toBe(2);
    expect(rankTask(task("WEB-5", "Set up redirects"), "red")).toBe(2);
    const ranked = rankTasks(
      [
        task("WEB-3", "Back up the shared drive"),
        task("WEB-4", "Set up redirects"),
        task("WEB-2", "Redesign the page"),
        task("WEB-1", "Unrelated"),
      ],
      "red",
    );
    expect(ranked.map((t) => t.identifier)).toEqual(["WEB-2", "WEB-4", "WEB-3"]);
  });

  it("prefers open tasks then the most recently changed at equal rank", () => {
    const ranked = rankTasks(
      [
        task("A-1", "Fix login", { status: "done", updatedAt: "2026-03-01T00:00:00Z" }),
        task("A-2", "Fix logout", { status: "open", updatedAt: "2026-01-01T00:00:00Z" }),
        task("A-3", "Fix search", { status: "open", updatedAt: "2026-02-01T00:00:00Z" }),
      ],
      "fix",
    );
    expect(ranked.map((t) => t.identifier)).toEqual(["A-3", "A-2", "A-1"]);
  });

  it("requires every term and rejects absent queries", () => {
    expect(rankTask(task("WEB-6", "Pay rent tomorrow"), "rent tomorrow")).toBe(2);
    expect(rankTask(task("WEB-6", "Pay rent tomorrow"), "rent friday")).toBeNull();
    expect(rankTask(task("WEB-6", "Pay rent"), "  ")).toBeNull();
  });
});

describe("palette board matching", () => {
  const website = { id: "1", name: "Website relaunch", key: "WEB" };
  const studio = { id: "2", name: "Studio operations", key: "OPS" };
  const boards = [website, studio];

  it("matches boards only on word starts", () => {
    expect(rankBoards(boards, "web").map((b) => b.id)).toEqual(["1"]);
    expect(rankBoards(boards, "site")).toEqual([]);
    expect(boardMatchesQuery(website, "relaunch")).toBe(true);
    expect(boardMatchesQuery(website, "web relaunch")).toBe(true);
  });

  it("ranks top boards by key equal, name start, then word start, at most two", () => {
    const website = { id: "1", name: "Website relaunch", key: "WEB" };
    const studioOps = { id: "2", name: "Studio operations", key: "OPS" };
    const studioArchive = { id: "3", name: "Studio archive", key: "STU" };
    const studio = { id: "4", name: "Studio", key: "STUD" };
    const boards = [website, studioOps, studioArchive, studio];
    expect(boardTopRank(website, "web")).toBe(0);
    expect(boardTopRank(studioOps, "stud")).toBe(1);
    expect(boardTopRank(studioArchive, "ops")).toBeNull();
    expect(boardTopRank(studioOps, "operations")).toBe(2);
    expect(topBoards(boards, "stud").map((b) => b.id)).toEqual(["4", "2"]);
    expect(topBoards(boards, "studio").map((b) => b.id)).toEqual(["2", "3"]);
    expect(topBoards(boards, "stud", 1).map((b) => b.id)).toEqual(["4"]);
    expect(topBoards(boards, "launch")).toEqual([]);
  });

  it("returns merged match ranges for emphasis", () => {
    expect(matchRanges("Set up redirects", "red")).toEqual([{ start: 7, end: 10 }]);
    expect(matchRanges("red red", "red")).toEqual([
      { start: 0, end: 3 },
      { start: 4, end: 7 },
    ]);
  });

  it("finds Toggle theme by theme words once three letters are typed", () => {
    expect(themeToggleMatchesQuery("dark")).toBe(true);
    expect(themeToggleMatchesQuery("dar")).toBe(true);
    expect(themeToggleMatchesQuery("light")).toBe(true);
    expect(themeToggleMatchesQuery("appearance")).toBe(true);
    expect(themeToggleMatchesQuery("mode")).toBe(true);
    expect(themeToggleMatchesQuery("toggle")).toBe(true);
    expect(themeToggleMatchesQuery("theme")).toBe(true);
    expect(themeToggleMatchesQuery("toggle theme")).toBe(true);
    expect(themeToggleMatchesQuery("dark mode")).toBe(true);
    expect(themeToggleMatchesQuery("light mode")).toBe(true);
    expect(themeToggleMatchesQuery("toggle dark")).toBe(true);
    expect(themeToggleMatchesQuery("dark theme")).toBe(true);
    expect(themeToggleMatchesQuery("da")).toBe(false);
    expect(themeToggleMatchesQuery("li")).toBe(false);
    expect(themeToggleMatchesQuery("d a r")).toBe(false);
    expect(themeToggleMatchesQuery("dark invoice")).toBe(false);
  });
});
