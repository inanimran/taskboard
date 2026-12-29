import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dueValue, parseDueInput } from "../args";
import { UsageError } from "../errors";
import { parseAddArgs } from "./add";

describe("parseAddArgs", () => {
  it("collects repeatable labels", () => {
    const parsed = parseAddArgs(["Fix login", "--label", "bug", "--label", "urgent"]);
    expect(parsed.title).toBe("Fix login");
    expect(parsed.labels).toEqual(["bug", "urgent"]);
  });

  it("parses repeatable --prop flags and rejects malformed ones", () => {
    const parsed = parseAddArgs(["Task", "--prop", "Area=Backend", "--prop", "Notes=a=b"]);
    expect(parsed.props).toEqual([
      { name: "Area", value: "Backend" },
      { name: "Notes", value: "a=b" },
    ]);
    expect(() => parseAddArgs(["Task", "--prop", "Area"])).toThrow(UsageError);
    expect(() => parseAddArgs(["Task", "--prop", "=Backend"])).toThrow(UsageError);
  });

  it("parses due words and explicit dates", () => {
    expect(parseAddArgs(["Task", "--due", "today"]).due).toEqual({ kind: "word", word: "today" });
    expect(parseAddArgs(["Task", "--due", "tomorrow"]).due).toEqual({ kind: "word", word: "tomorrow" });
    expect(parseAddArgs(["Task", "--due", "2026-12-22"]).due).toEqual({
      kind: "date",
      value: "2026-12-22",
    });
    expect(parseAddArgs(["Task", "--due", "2026-12-22T09:30"]).due).toEqual({
      kind: "datetime",
      value: "2026-12-22T09:30",
    });
  });

  it("rejects invalid due values and priorities", () => {
    expect(() => parseAddArgs(["Task", "--due", "2027-02-31"])).toThrow(UsageError);
    expect(() => parseAddArgs(["Task", "--due", "someday"])).toThrow(UsageError);
    expect(() => parseAddArgs(["Task", "--priority", "urgent"])).toThrow(UsageError);
  });

  it("treats --notes - as stdin and rejects --notes with --notes-file", () => {
    expect(parseAddArgs(["Task", "--notes", "-"]).notes).toEqual({ kind: "stdin" });
    expect(() => parseAddArgs(["Task", "--notes", "x", "--notes-file", "f"])).toThrow(UsageError);
  });
});

describe("due dates for agents", () => {
  it("resolves relative days and times in the owner's time zone", () => {
    const now = new Date("2026-12-23T04:30:00.000Z");
    const cases: Array<[string, string, string]> = [
      ["today", "America/New_York", "2026-12-22"],
      ["tomorrow", "America/New_York", "2026-12-23"],
      ["today", "Europe/Berlin", "2026-12-23"],
      ["tue", "America/New_York", "2026-12-29"],
      ["wed", "America/New_York", "2026-12-23"],
      ["fri", "America/New_York", "2026-12-25"],
      ["Dec 28", "America/New_York", "2026-12-28"],
      ["Dec 1", "America/New_York", "2027-12-01"],
      ["2026-12-30", "America/New_York", "2026-12-30"],
      ["2026-12-30 17:30", "America/New_York", "2026-12-30T17:30"],
      ["tomorrow 5pm", "America/New_York", "2026-12-23T22:00:00.000Z"],
      ["tomorrow 17:30", "Europe/Berlin", "2026-12-24T16:30:00.000Z"],
      ["fri 17:30", "America/New_York", "2026-12-25T22:30:00.000Z"],
      ["Dec 28 5:30pm", "America/New_York", "2026-12-28T22:30:00.000Z"],
      ["17:30", "America/New_York", "2026-12-23T22:30:00.000Z"],
      ["9am", "America/New_York", "2026-12-23T14:00:00.000Z"],
    ];
    for (const [input, tz, expected] of cases) {
      expect(dueValue(parseDueInput(input), tz, now), `${input} in ${tz}`).toBe(expected);
    }
    expect(() => parseDueInput("someday")).toThrow(/fri/);
  });

  it("rejects old years and misplaced next, and splits date and time on any whitespace", () => {
    expect(() => parseDueInput("0999-12-31")).toThrow(UsageError);
    expect(() => parseDueInput("next Dec 28")).toThrow(UsageError);
    expect(parseDueInput("2026-12-30\t17:30")).toEqual({ kind: "datetime", value: "2026-12-30T17:30" });
  });

  it("adds and removes labels with edit through the bulk endpoint", async () => {
    const dir = mkdtempSync(join(tmpdir(), "taskboard-cli-"));
    const oldXdg = process.env.XDG_CONFIG_HOME;
    const oldUrl = process.env.TASKBOARD_URL;
    const oldToken = process.env.TASKBOARD_TOKEN;
    const originalFetch = globalThis.fetch;
    let bulkBody: unknown;
    try {
      process.env.XDG_CONFIG_HOME = dir;
      process.env.TASKBOARD_URL = "http://edit.example:4820";
      process.env.TASKBOARD_TOKEN = "test-token";
      const task = {
        id: "t1",
        identifier: "WEB-1",
        boardId: "b1",
        labels: [{ id: "l1", name: "bug", color: null }],
      };
      let labels = task.labels;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const method = init?.method ?? "GET";
        if (url.endsWith("/api/v1/workspaces/_self/tasks/WEB-1") && method === "GET") {
          return new Response(JSON.stringify({ ...task, labels }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.endsWith("/api/v1/workspaces/_self/boards/b1/labels") && method === "GET") {
          return new Response(
            JSON.stringify([
              { id: "l1", name: "bug", color: null },
              { id: "l2", name: "urgent", color: null },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.endsWith("/api/v1/workspaces/_self/tasks/bulk") && method === "POST") {
          bulkBody = JSON.parse(String(init?.body));
          // Someone else added l3; the server's add/remove keeps it.
          labels = [
            { id: "l2", name: "urgent", color: null },
            { id: "l3", name: "later", color: null },
          ];
          return new Response(JSON.stringify({ batchId: "b1", dryRun: false, tasks: 1, subtasks: 0 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      }) as typeof fetch;

      const { run } = await import("./edit");
      await run(["WEB-1", "--label", "urgent", "--unlabel", "bug"]);
      expect(bulkBody).toEqual({ ids: ["t1"], addLabelIds: ["l2"], removeLabelIds: ["l1"] });
    } finally {
      globalThis.fetch = originalFetch;
      if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = oldXdg;
      if (oldUrl === undefined) delete process.env.TASKBOARD_URL;
      else process.env.TASKBOARD_URL = oldUrl;
      if (oldToken === undefined) delete process.env.TASKBOARD_TOKEN;
      else process.env.TASKBOARD_TOKEN = oldToken;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
