import { expect, it, vi } from "vitest";
import { addToast, dropToast, type ToastEntry, type ToastMember, toastView } from "./toastStack";

const toast = (id: string, fields: Partial<ToastMember> = {}): ToastMember => ({ id, title: id, ...fields });
const done = (id: string, onClick = () => {}) =>
  toast(id, {
    group: { key: "done", title: (count) => `Completed ${count} tasks` },
    action: { label: "Undo", onClick },
  });
const stackOf = (...toasts: ToastMember[]) => toasts.reduce<ToastEntry[]>(addToast, []);
const titles = (stack: ToastEntry[]) => stack.map((entry) => toastView(entry).title);

it("joins similar toasts in a row and undoes them all, newest first", () => {
  const undone: string[] = [];
  const stack = stackOf(
    toast("saved"),
    done("a", () => undone.push("a")),
    done("b", () => undone.push("b")),
  );
  expect(titles(stack)).toEqual(["Completed 2 tasks"]);
  toastView(stack[0] as ToastEntry).action?.onClick();
  expect(undone).toEqual(["b", "a"]);
});

it("leaves a failed one out of the group, and closes with the last", () => {
  const undo = vi.fn();
  const one = dropToast(stackOf(done("a"), done("b", undo)), "a");
  expect(titles(one)).toEqual(["b"]);
  expect(dropToast(one, "b")[0]?.exiting).toBe(true);
});

it("replaces other toasts but keeps unread errors for later", () => {
  expect(titles(stackOf(toast("saved"), toast("failed", { variant: "danger" }), done("a")))).toEqual([
    "failed",
    "a",
  ]);
});
