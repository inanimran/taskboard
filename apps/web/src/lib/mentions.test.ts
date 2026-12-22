import type { TaskMentionRef } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import {
  detectMentionTrigger,
  type MentionRankable,
  mapSourceOffsetToValue,
  rankMentionTasks,
  resolveMentionRef,
  shortenMentionTitle,
  shouldCloseOnSpace,
} from "./mentions";

const ref = (overrides: Partial<TaskMentionRef> = {}): TaskMentionRef => ({
  text: "WEB-1",
  id: "t1",
  identifier: "WEB-1",
  title: "Rewrite homepage",
  status: "open",
  stageId: "s1",
  boardId: "b1",
  deleted: false,
  ...overrides,
});

const task = (overrides: Partial<MentionRankable> = {}): MentionRankable => ({
  id: "t1",
  identifier: "WEB-1",
  title: "Rewrite homepage",
  boardId: "b1",
  stageId: "s1",
  status: "open",
  updatedAt: "2026-12-22T10:00:00.000Z",
  ...overrides,
});

describe("mention helpers", () => {
  it("shortens long titles at the end of a word, within 60 characters", () => {
    expect(shortenMentionTitle("Short title")).toBe("Short title");
    expect(shortenMentionTitle("  Multiple   spaces  ")).toBe("Multiple spaces");
    const long = "A very long task title that definitely exceeds sixty characters";
    const shortened = shortenMentionTitle(long);
    expect(shortened.length).toBeLessThanOrEqual(60);
    expect(shortened.endsWith("…")).toBe(true);
    expect(shortenMentionTitle(null)).toBe("");
  });

  it("resolves moved tasks by written id, falls back to picked and cache, and skips self", () => {
    const moved = ref({ text: "OLD-4", id: "t4", identifier: "WEB-9" });
    expect(resolveMentionRef({ text: "old-4", identifier: "OLD-4" }, { mentions: [moved] })).toEqual(moved);

    const picked = new Map([["WEB-2", ref({ id: "t2", identifier: "WEB-2", text: "WEB-2" })]]);
    expect(resolveMentionRef({ text: "WEB-2", identifier: "WEB-2" }, { picked })?.id).toBe("t2");

    const fromCache = ref({ id: "t3", identifier: "API-3", text: "API-3" });
    expect(
      resolveMentionRef(
        { text: "api-3", identifier: "API-3" },
        { lookupTask: (id) => (id === "API-3" ? fromCache : undefined) },
      )?.id,
    ).toBe("t3");

    expect(
      resolveMentionRef({ text: "WEB-2", identifier: "WEB-2" }, { picked, sourceTaskId: "t2" }),
    ).toBeNull();
    expect(resolveMentionRef({ text: "NOPE-9", identifier: "NOPE-9" }, { picked })).toBeNull();
  });

  it("maps source offsets past markdown escapes and entities", () => {
    const src = "skip \\@WEB-1 and @WEB-1";
    const val = "skip @WEB-1 and @WEB-1";
    expect(mapSourceOffsetToValue(src, val, src.lastIndexOf("@WEB-1"), "@WEB-1")).toBe(
      val.lastIndexOf("@WEB-1"),
    );

    const entSrc = "a &amp; @WEB-2";
    const entVal = "a & @WEB-2";
    expect(mapSourceOffsetToValue(entSrc, entVal, entSrc.indexOf("@WEB-2"), "@WEB-2")).toBe(
      entVal.indexOf("@WEB-2"),
    );
  });

  it("detects @ triggers at word starts and skips words, escapes, and code", () => {
    expect(detectMentionTrigger("@", 1)).toEqual({ at: 0, end: 1, query: "" });
    expect(detectMentionTrigger("see (@web-1", 11)).toEqual({ at: 5, end: 11, query: "web-1" });
    expect(detectMentionTrigger("check @rewrite home", 19)).toEqual({
      at: 6,
      end: 19,
      query: "rewrite home",
    });

    expect(detectMentionTrigger("user@example", 12)).toBeNull();
    expect(detectMentionTrigger("\\@web", 5)).toBeNull();
    expect(detectMentionTrigger("@ ", 2)).toBeNull();
    expect(detectMentionTrigger("@a  b", 5)).toBeNull();
    expect(detectMentionTrigger("`@web", 5)).toBeNull();
    expect(detectMentionTrigger("`ok` @web", 9)).toEqual({ at: 5, end: 9, query: "web" });
    expect(detectMentionTrigger("```\n@web", 8)).toBeNull();
    expect(detectMentionTrigger("```\ncode\n```\n@web", 17)).toEqual({ at: 13, end: 17, query: "web" });

    expect(shouldCloseOnSpace("nope ", 0)).toBe(true);
    expect(shouldCloseOnSpace("rewrite ", 1)).toBe(false);
    expect(shouldCloseOnSpace("nope", 0)).toBe(false);
  });

  it("ranks candidates by palette match, current board, open status, and recency", () => {
    const items = [
      task({ id: "done-local", identifier: "WEB-1", title: "Fix nav", boardId: "b1", status: "done" }),
      task({ id: "open-other", identifier: "API-2", title: "Fix nav", boardId: "b2", status: "open" }),
      task({ id: "open-local", identifier: "WEB-3", title: "Fix nav", boardId: "b1", status: "open" }),
      task({ id: "recent-local", identifier: "WEB-4", title: "Fix nav", boardId: "b1", status: "open" }),
      task({ id: "self", identifier: "WEB-5", title: "Fix nav", boardId: "b1", status: "open" }),
    ];

    const ranked = rankMentionTasks(items, "fix", {
      currentBoardId: "b1",
      currentTaskId: "self",
      recentOrder: new Map([["recent-local", 0]]),
    });
    expect(ranked.map((t) => t.id)).toEqual(["recent-local", "open-local", "done-local", "open-other"]);

    const exact = rankMentionTasks(items, "API-2", { currentBoardId: "b1" });
    expect(exact.map((t) => t.id)).toEqual(["open-other"]);
  });
});
