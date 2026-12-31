// @vitest-environment happy-dom
import { EditorState } from "@codemirror/state";
import { expect, it } from "vitest";
import { livePreview } from "./livePreview";
import { markdown } from "./NotesEditor";
import { changeUploads, placeUpload, uploadMarks } from "./noteFiles";
import { setEditing } from "./noteState";

it("shows an upload in front of the next line, never between a line and its break", () => {
  const doc = "One\nTwo\n\n| a |\n| - |\n| 1 |\nend";
  const rowsFor = (at: number) => {
    const empty = EditorState.create({ doc, extensions: [markdown, livePreview, uploadMarks] });
    const { state } = empty.update({ effects: changeUploads.of({ set: [{ id: "u", at }] }) });
    const typed = state.update({ changes: { from: at, insert: "!" } }).state;
    expect(typed.doc.toString()).not.toContain("u");
    return [state, typed].map((now) => {
      const at = now.field(uploadMarks).rows.iter().from;
      return now.sliceDoc(at - 1, at) === "\n" ? now.doc.lineAt(at).number : `end ${at === now.doc.length}`;
    });
  };
  // Typing there would lose the break: the editor reads both as one.
  expect(rowsFor(3)).toEqual([2, 2]);
  expect(rowsFor(doc.length)).toEqual(["end true", "end true"]);
});

it("puts links where their rows are, in the order of the files, and leaves the cursor in its text", () => {
  const edit = (doc: string, cursor: number, at: number[]) => {
    const extensions = [markdown, livePreview, uploadMarks];
    const empty = EditorState.create({ doc, selection: { anchor: cursor }, extensions });
    const set = at.map((position, index) => ({ id: String(index), at: position }));
    let { state } = empty.update({ effects: [setEditing.of(true), changeUploads.of({ set })] });
    return {
      type: (text: string) => {
        state = state.update(state.replaceSelection(text)).state;
      },
      arrive: (id: string, link = `[${id}](/${id})`) => {
        state = state.update(placeUpload(state, { id }, link)).state;
      },
      text: () => {
        const { head } = state.selection.main;
        return `${state.sliceDoc(0, head)}|${state.sliceDoc(head)}`;
      },
      rows: () => state.field(uploadMarks).list.map(({ id }) => id),
    };
  };
  const line = edit("One\nTwo", 3, [3, 3, 3]);
  line.type("!");
  line.arrive("1");
  line.arrive("0");
  expect(line.rows()).toEqual(["2"]);
  line.arrive("2");
  expect(line.text()).toBe("One!|\n[0](/0)\n[1](/1)\n[2](/2)\nTwo");
  // On a line of its own, typing goes on below the file.
  const blank = edit("One\n\nTwo", 4, [4]);
  blank.arrive("0");
  expect(blank.text()).toBe("One\n[0](/0)\n|\nTwo");
  // Tried again although it is there.
  const twice = edit("[a](/x)\nTwo", 0, [3]);
  twice.arrive("0", "[b](/x)");
  expect([twice.text(), twice.rows()]).toEqual(["|[a](/x)\nTwo", []]);
});
