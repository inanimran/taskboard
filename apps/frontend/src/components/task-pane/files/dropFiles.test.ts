// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { takeDrops } from "./dropFiles";

afterEach(() => {
  document.body.replaceChildren();
});

const drag = (target: Element, type: string, items: object[]) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const types = items.length > 0 ? ["Files"] : ["text/plain"];
  target.dispatchEvent(Object.assign(event, { dataTransfer: { types, items }, clientX: 3, clientY: 4 }));
  return event;
};
const item = (name: string, isDirectory = false) => ({
  kind: "file",
  getAsFile: () => new File(["x"], name),
  webkitGetAsEntry: () => ({ name, isDirectory }),
});

it("gives dropped files to the text under the pointer or to the task, and leaves dragged text alone", () => {
  document.body.innerHTML = `<div id="pane"><p></p><div data-drop="notes"><b></b></div></div>`;
  const [pane, beside, notes] = ["#pane", "p", "b"].map(
    (name) => document.querySelector(name) as HTMLElement,
  );
  const taken: unknown[] = [];
  const onOver = vi.fn();
  const editor = vi.fn();
  notes?.addEventListener("drop", editor);
  const stop = takeDrops(pane as HTMLElement, {
    onOver,
    onDrop: (place, files, point) => taken.push([place, files.map(({ name }) => name), point]),
    onFolders: (names) => taken.push(names),
  });
  expect(drag(notes as Element, "dragover", [item("a")]).defaultPrevented).toBe(true);
  expect(onOver).toHaveBeenLastCalledWith("notes");
  drag(notes as Element, "drop", [item("a"), item("b")]);
  expect(onOver).toHaveBeenLastCalledWith(null);
  drag(beside as Element, "drop", [item("c"), item("Photos", true)]);
  expect(taken).toEqual([["notes", ["a", "b"], { x: 3, y: 4 }], ["Photos"], ["task", ["c"], { x: 3, y: 4 }]]);
  expect(editor).not.toHaveBeenCalled();
  expect(drag(notes as Element, "drop", []).defaultPrevented).toBe(false);
  expect(editor).toHaveBeenCalledTimes(1);
  stop();
  expect(drag(notes as Element, "drop", [item("a")]).defaultPrevented).toBe(false);
});
