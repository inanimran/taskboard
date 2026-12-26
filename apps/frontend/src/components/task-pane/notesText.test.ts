import type { TaskActivityEntry } from "@taskboard/client";
import { expect, it } from "vitest";
import { agentNoteLines, alignLines, changedLines } from "./notesText";

it("lists only the lines that differ", () => {
  expect(changedLines("a\nb\nc\nd", "a\nc\nx\nd")).toEqual([
    { kind: "removed", text: "b" },
    { kind: "added", text: "x" },
  ]);
});

it("lists each removed line once in reading order", () => {
  expect(changedLines("## A\n\n- one\n- two", "# B\n\n- new")).toEqual([
    { kind: "removed", text: "## A" },
    { kind: "added", text: "# B" },
    { kind: "removed", text: "- one" },
    { kind: "removed", text: "- two" },
    { kind: "added", text: "- new" },
  ]);
});

it("never lists a source line twice with moved or repeated lines", () => {
  const cases: Array<[string, string]> = [
    ["a\nb\na\nc\nb", "b\nc\na\nb\na"],
    ["- two\n- one\n\n\n- two", "\n- two\n- new\n\n- one"],
    ["a\nb\nb\nc\nd\na", "d\na\nb\nc\nb\na"],
  ];
  for (const [from, to] of cases) {
    const a = from.split("\n");
    const b = to.split("\n");
    const kept = new Set([...alignLines(a, b)].filter((index) => index >= 0));
    const expected = a.filter((line, index) => !kept.has(index) && line.trim()).sort();
    const removed = changedLines(from, to)
      .filter((change) => change.kind === "removed")
      .map((change) => change.text)
      .sort();
    expect(removed, from).toEqual(expected);
  }
});

it("knows which lines agents added since a visit, and drops them once rewritten", () => {
  const edit = (at: string, actor: string, from: string, to: string) =>
    ({ at, actor, details: { changes: { notes: { from, to } } } }) as unknown as TaskActivityEntry;
  const entries = [
    edit("4", "alex", "one\ntwo\nthree\nfour", "one\ntwo\nthree, mine\nfour"),
    edit("3", "token:Claude", "one\ntwo", "one\ntwo\nthree\nfour"),
    edit("1", "token:Claude", "one", "one\ntwo"),
  ];
  const marks = agentNoteLines(entries, "2");
  expect([...marks.lines]).toEqual([4]);
  expect(marks.text).toBe("one\ntwo\nthree, mine\nfour");
});

it("marks only the duplicate line the agent added", () => {
  const edit = (at: string, actor: string, from: string, to: string) =>
    ({ at, actor, details: { changes: { notes: { from, to } } } }) as unknown as TaskActivityEntry;
  const entries = [edit("2", "token:Claude", "done\nkeep\nother", "done\nkeep\nother\ndone\nnew agent line")];
  const marks = agentNoteLines(entries, "1");
  expect([...marks.lines]).toEqual([4, 5]);
});
