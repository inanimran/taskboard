// @vitest-environment happy-dom
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keepCaret, useKeepCaret } from "./keepCaret";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

let setText: (text: string) => void;
function Field() {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [text, set] = useState("Look");
  setText = set;
  useKeepCaret(ref, "key", text);
  return <textarea ref={ref} value={text} onChange={() => {}} />;
}

it("puts the cursor back after a link is added, and never after a later change", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<Field />));
  const field = document.querySelector("textarea") as HTMLTextAreaElement;
  field.focus();
  field.setSelectionRange(2, 2);
  await act(async () => {
    keepCaret("key");
    setText("Look\nlink");
  });
  expect(field.selectionStart).toBe(2);

  // Nothing was added this time. What comes later is typed.
  keepCaret("key");
  await new Promise((resolve) => setTimeout(resolve, 5));
  field.setSelectionRange(5, 5);
  await act(async () => setText("Look\nlink!"));
  expect(field.selectionStart).not.toBe(2);
  await act(async () => root.unmount());
});
