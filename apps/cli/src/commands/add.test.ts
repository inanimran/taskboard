import { describe, expect, it } from "vitest";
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
