import type { TaskActivityEntry } from "@taskboard/client";
import { expect, it } from "vitest";
import { agentNoteLines, changedLines } from "./notesText";

it("lists only the lines that differ", () => {
  expect(changedLines("a\nb\nc\nd", "a\nc\nx\nd")).toEqual([
    { kind: "removed", text: "b" },
    { kind: "added", text: "x" },
  ]);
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
