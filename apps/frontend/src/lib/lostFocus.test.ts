import { expect, it } from "vitest";
import { keysAreText, keysStayWithPane, rowMayTakeOver } from "./lostFocus";

const text = { inPane: true, isText: true, cutOff: true };

it("lets a row take over from another row, but never from the open pane", () => {
  expect(rowMayTakeOver({ inPane: false, isText: false, cutOff: true }, true)).toBe(true);
  expect(rowMayTakeOver(null, true)).toBe(true);
  expect(rowMayTakeOver(text, true)).toBe(false);
  expect(rowMayTakeOver({ ...text, isText: false, cutOff: false }, true)).toBe(false);
  expect(rowMayTakeOver(text, false)).toBe(true);
});

it("takes keys as text only when a pane's text field went away while it was in use", () => {
  expect(keysAreText(text, true)).toBe(true);
  expect(keysAreText({ ...text, cutOff: false }, true)).toBe(false);
  expect(keysAreText({ ...text, isText: false }, true)).toBe(false);
  expect(keysStayWithPane({ ...text, isText: false }, true)).toBe(true);
  expect(keysAreText(text, false)).toBe(false);
});
