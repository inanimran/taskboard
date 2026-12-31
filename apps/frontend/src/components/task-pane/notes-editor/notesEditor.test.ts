import { defineLanguageFacet, Language } from "@codemirror/language";
import { EditorSelection, EditorState } from "@codemirror/state";
import { GFM, parser } from "@lezer/markdown";
import { expect, it } from "vitest";
import { changedPart } from "../draftState";
import { continueMarkup, parseListLine, shiftItems } from "./noteCommands";
import { layoutNotes, rawLines } from "./noteLayout";
import { applyToSource, toDocument } from "./noteSource";
import { checkboxChange, notePreview } from "./noteState";

const markdown = new Language(defineLanguageFacet(), parser.configure(GFM), [], "markdown");
const stateOf = (doc: string, cursor = 0) =>
  EditorState.create({ doc, selection: EditorSelection.cursor(cursor), extensions: [markdown, notePreview] });

it("keeps every byte an edit doesn't touch, whatever line breaks the text has", () => {
  for (const source of [
    "one\r\ntwo  \r\n\r\n\tthree",
    "mixed\r\nbreaks\nand\rold ones\r\n",
    "* a\n*   b\t \n1) c\n\n***\n<!-- x -->\n[broken](\n```\nopen",
    `${"long ".repeat(5000)}\r\nend`,
    "",
  ]) {
    const document = toDocument(source);
    const state = stateOf(document);
    expect(state.doc.toString()).toBe(document);
    for (const at of [0, Math.floor(document.length / 2), document.length]) {
      const typed = applyToSource(source, state.changes({ from: at, insert: "X" }));
      expect(typed.replace("X", "")).toBe(source);
      expect(toDocument(typed)).toBe(`${document.slice(0, at)}X${document.slice(at)}`);
    }
  }
});

it("gives new lines the breaks of the text and can remove any of them", () => {
  const edit = (source: string, ...changes: Array<{ from: number; to?: number; insert?: string }>) =>
    applyToSource(source, stateOf(toDocument(source)).changes(changes));
  expect(edit("a\r\nb\r\nc", { from: 1, insert: "\nx" }, { from: 3, to: 4 })).toBe("a\r\nx\r\nbc");
  expect(edit("a\rX\nb", { from: 2, to: 3 })).toBe("a\n\nb");
});

it("changes one character for a checkbox", () => {
  const source = "- [ ] one\r\n  1. [x] two\r\n- [z] no";
  const state = stateOf(toDocument(source));
  const toggle = (item: string) => {
    const change = checkboxChange(state, state.doc.toString().indexOf(item));
    return change && applyToSource(source, state.update(change).changes);
  };
  expect(toggle("- [ ] one")).toBe(source.replace("[ ]", "[x]"));
  expect(toggle("1. [x]")).toBe(source.replace("[x]", "[ ]"));
  expect(toggle("- [z]")).toBeNull();
});

it("replaces only what differs when the text changes elsewhere, and leaves the cursor in its text", () => {
  const before = "intro\nold line\nmine";
  const after = "intro\nnew line\nand more\nmine";
  const state = stateOf(before, before.length - 2);
  const next = state.update({ changes: changedPart(before, after) }).state;
  expect(next.doc.toString()).toBe(after);
  expect(next.sliceDoc(next.selection.main.head)).toBe("ne");
});

it("shows the cursor's line raw, or its whole code block or table", () => {
  const doc = "# Title\n\ntext\n\n```js\na\n\nb\n```\n\n| a |\n|---|\n| b |\n\n- item";
  const { looks } = stateOf(doc).field(notePreview);
  const raw = Array.from({ length: looks.length }, (_, index) => {
    const { first, last } = rawLines(looks, index + 1);
    return `${first}-${last}`;
  });
  expect(raw.slice(0, 4)).toEqual(["1-1", "2-2", "3-3", "4-4"]);
  expect(raw.slice(4, 9)).toEqual(Array(5).fill("5-9"));
  expect(raw.slice(10, 13)).toEqual(Array(3).fill("11-13"));
  expect(raw[14]).toBe("15-15");
});

it("keeps the space between blocks the same for any number of blank lines", () => {
  const spaceIn = (doc: string, open: number | null = null) => {
    const state = stateOf(doc);
    const looks = layoutNotes(state.doc, state.field(notePreview).tree, true, open);
    return looks.reduce(
      (sum, { kind, gap, height }) => sum + gap + (kind === "blank" ? (height ?? 0) : 0),
      0,
    );
  };
  expect(spaceIn("one\n\ntwo")).toBe(12);
  expect(spaceIn("one\n\n\n\ntwo")).toBe(12);
  expect(spaceIn("one\n- two")).toBe(12);
  expect(spaceIn("one\n\n# two")).toBe(16);
  expect(spaceIn("# one\n\ntwo")).toBe(4);
  // A line being written on has the room its text will need.
  expect(spaceIn("one\n\n\n\ntwo", 3)).toBe(12 + 22 + 12);
  expect(spaceIn("one\n\n", 3)).toBe(12 + 22);
});

it("reads list items and their quotes with the same groups", () => {
  const item = (
    quote: string,
    indent: string,
    bullet: string,
    space: string,
    checkbox: string,
    text: string,
  ) => ({ quote, indent, bullet, space, checkbox, text });
  const cases: Array<[string, ReturnType<typeof parseListLine>]> = [
    ["> > - a", item("> > ", "", "-", " ", "", "a")],
    [">- a", item(">", "", "-", " ", "", "a")],
    [">  - a", item("> ", " ", "-", " ", "", "a")],
    ["\t>\t- a", item("\t>\t", "", "-", " ", "", "a")],
    ["> >", null],
    ["- [ ] a", item("", "", "-", " ", "[ ] ", "a")],
    ["1. a", item("", "", "1.", " ", "", "a")],
    ["1) a", item("", "", "1)", " ", "", "a")],
    ["10. a", item("", "", "10.", " ", "", "a")],
    ["> - [x] done", item("> ", "", "-", " ", "[x] ", "done")],
    ["> > - [ ] task", item("> > ", "", "-", " ", "[ ] ", "task")],
    [">  - [X] done", item("> ", " ", "-", " ", "[X] ", "done")],
    [">- [ ] a", item(">", "", "-", " ", "[ ] ", "a")],
    ["  >  >  - a", item("  >  > ", " ", "-", " ", "", "a")],
    ["> -", item("> ", "", "-", "", "", "")],
    [">-", item(">", "", "-", "", "", "")],
    [">", null],
    ["plain text", null],
    [">   [ ] a", null],
    [">\t> - a", item(">\t> ", "", "-", " ", "", "a")],
    [">  ", null],
    ["- [ ]", item("", "", "-", " ", "[ ]", "")],
    ["- [z] no", item("", "", "-", " ", "", "[z] no")],
    ["999999999. a", item("", "", "999999999.", " ", "", "a")],
    ["1234567890. a", null],
    ["> > > - *", item("> > > ", "", "-", " ", "", "*")],
  ];
  for (const [line, expected] of cases) expect(parseListLine(line), line).toEqual(expected);
});

it("reads long lines of quotes and spaces in linear time", () => {
  const lines = [`${">  ".repeat(5000)}x`, `${"> ".repeat(5000)}x`, `${" \t".repeat(5000)}>`];
  const start = performance.now();
  for (const line of lines) expect(parseListLine(line)).toBeNull();
  expect(performance.now() - start).toBeLessThan(250);
});

it("continues lists on Enter and ends them on an empty item", () => {
  const enter = (before: string, after = "") => {
    let state = stateOf(before + after, before.length);
    continueMarkup({ state, dispatch: (tr: { state: EditorState }) => (state = tr.state) });
    const { head } = state.selection.main;
    return `${state.sliceDoc(0, head)}|${state.sliceDoc(head)}`;
  };
  expect(enter("- [x] done", " part")).toBe("- [x] done\n- [ ] | part");
  expect(enter("9. nine")).toBe("9. nine\n10. |");
  expect(enter("- a\n  - ")).toBe("- a\n- |");
  expect(enter("- a\n- [ ] ", "\n\nafter")).toBe("- a\n\n|\n\nafter");
  expect(enter("```\n- code")).toBe("```\n- code\n|");
});

it("takes one level off a tab-indented item, whatever tabs and spaces it uses", () => {
  const shift = (before: string, outwards: boolean) => {
    let state = stateOf(before, before.length);
    const ran = shiftItems(outwards)({
      state,
      dispatch: (tr: { state: EditorState }) => (state = tr.state),
    } as never);
    return { ran, text: state.doc.toString() };
  };
  expect(shift("- a\n  - b\n\t\t- c", true)).toEqual({ ran: true, text: "- a\n  - b\n  - c" });
  expect(shift("- a\n\t- b", true).text).toBe("- a\n- b");
  expect(shift("- a\n- b", false).text).toBe("- a\n  - b");
});

it("leaves Tab and Shift+Tab to the browser where no list level changes", () => {
  for (const text of ["- top", "plain text"]) {
    let state = stateOf(text, text.length);
    const run = (outwards: boolean) =>
      shiftItems(outwards)({ state, dispatch: (tr: { state: EditorState }) => (state = tr.state) } as never);
    expect(run(false)).toBe(false);
    expect(run(true)).toBe(false);
  }
});

it("gives a file on its own line the space of a paragraph, with and without blank lines, also in a list", () => {
  const file = "![a \\[1\\].png](/api/v1/files/0f8fad5b-d9cb-469f-a165-708677289501)";
  /** The space above each line; a blank line is all space. */
  const spaces = (doc: string) => {
    const state = stateOf(doc);
    return layoutNotes(state.doc, state.field(notePreview).tree, false, null).map(({ kind, gap, height }) =>
      kind === "blank" ? height : gap,
    );
  };
  expect(spaces(`One\n${file}\n${file}\nTwo\nThree`)).toEqual([0, 12, 12, 12, 0]);
  expect(spaces(`One\n\n${file}\nTwo`)).toEqual([0, 12, 0, 12]);
  expect(spaces(`- one\n${file}\n- two\n- three`)).toEqual([0, 12, 12, 0]);
  expect(spaces(`One\nsee ${file} here\nTwo`)).toEqual([0, 0, 0]);
});
