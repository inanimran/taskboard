import { expect, it, vi } from "vitest";
import {
  addToast,
  addUndo,
  createUndoQueue,
  dropToast,
  forgetUndo,
  forgetUndoToast,
  replaceUndo,
  restoredMessage,
  restoreUndo,
  runUndo,
  type ToastEntry,
  type ToastMember,
  takeUndo,
  toastView,
  UNDO_TTL_MS,
  type UndoEntry,
} from "./toastStack";

const toast = (id: string, fields: Partial<ToastMember> = {}): ToastMember => ({ id, title: id, ...fields });
const done = (id: string, onClick = () => {}) =>
  toast(id, {
    group: {
      key: "done",
      title: (count) => `Completed ${count} tasks`,
      undoTitle: (count) => `Reopened ${count} tasks`,
    },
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

const undoStep = (name: string, log: string[], toastId?: string) => ({
  restored: `Restored ${name}`,
  ...(toastId ? { toastId } : {}),
  run: () => void log.push(name),
});

it("keeps the newest ten undos, newest first, once each and only for five minutes", () => {
  const log: string[] = [];
  let history: UndoEntry[] = [];
  for (let i = 0; i < 12; i += 1) {
    history = addUndo(history, `u${i}`, undoStep(`u${i}`, log), i * 1000, i + 1);
  }
  expect(history).toHaveLength(10);
  const first = takeUndo(history, 20_000);
  expect(first.entry?.key).toBe("u11");
  expect(takeUndo(first.history, 20_000).entry?.key).toBe("u10");
  expect(takeUndo(first.history, UNDO_TTL_MS + 20_000).entry).toBeUndefined();
});

it("runs an entry once, newest step first", async () => {
  const log: string[] = [];
  let history = addUndo([], "u1", undoStep("a", log), 0, 1);
  history = addUndo(history, "u2", undoStep("b", log), 1, 2);
  const taken = takeUndo(history, 2);
  expect(taken.entry).toBeDefined();
  expect(await runUndo(taken.entry as UndoEntry)).toBe(true);
  expect(await runUndo(taken.entry as UndoEntry)).toBe(false);
  expect(log).toEqual(["b"]);
  expect(takeUndo(taken.history, 3).entry?.key).toBe("u1");
});

it("undoes a grouped toast together, and forgets a failed member", async () => {
  const log: string[] = [];
  let history: UndoEntry[] = [];
  history = addUndo(history, "g", undoStep("a", log, "a"), 0, 1, "g");
  history = addUndo(history, "g", undoStep("b", log, "b"), 1, 2, "g");
  expect(history).toHaveLength(1);
  history = forgetUndoToast(history, "a");
  const taken = takeUndo(history, 2);
  expect(taken.entry?.steps).toHaveLength(1);
  await runUndo(taken.entry as UndoEntry);
  expect(log).toEqual(["b"]);
  expect(forgetUndoToast(taken.history, "b")).toEqual([]);
});

it("replaces an edit's step, moving it to the top and refreshing its time", () => {
  const log: string[] = [];
  let history = addUndo([], "u0", undoStep("old", log), 0, 1);
  history = replaceUndo(history, "edit", undoStep("first", log), 10, 2);
  history = addUndo(history, "u1", undoStep("newer", log), 15, 3);
  history = replaceUndo(history, "edit", undoStep("second", log), 20, 4);
  expect(history.map((entry) => entry.key)).toEqual(["u0", "u1", "edit"]);
  expect(history.at(-1)?.at).toBe(20);
  const taken = takeUndo(history, 30);
  expect(taken.entry?.key).toBe("edit");
  expect(restoredMessage(taken.entry as UndoEntry)).toBe("Restored second");
});

it("keeps steps in the order they started and waits for a saving change", async () => {
  const log: string[] = [];
  let release!: () => void;
  const saving = new Promise<void>((resolve) => {
    release = resolve;
  });
  let history = addUndo([], "drag-1", undoStep("drag-1", log), 0, 1);
  history = addUndo(
    history,
    "drag-2",
    {
      restored: "Drag 2",
      run: async () => {
        await saving;
        log.push("drag-2");
      },
    },
    1,
    2,
  );
  const first = takeUndo(history, 2);
  expect(first.entry?.key).toBe("drag-2");
  const running = runUndo(first.entry as UndoEntry);
  await Promise.resolve();
  expect(log).toEqual([]);
  release();
  expect(await running).toBe(true);
  expect(log).toEqual(["drag-2"]);
  history = forgetUndo(addUndo(first.history, "failed", undoStep("failed", log), 3, 3), "failed");
  expect(takeUndo(history, 4).entry?.key).toBe("drag-1");
});

it("puts a failed undo back in its old place so it can be tried again", async () => {
  const log: string[] = [];
  let tries = 0;
  const step = {
    restored: "Restored b",
    run: () => {
      tries += 1;
      if (tries === 1) return "failed" as const;
      log.push("b");
      return true;
    },
  };
  let history = addUndo([], "a", undoStep("a", log), 0, 1);
  history = addUndo(history, "b", step, 1, 2);
  const taken = takeUndo(history, 2);
  expect(taken.entry?.key).toBe("b");
  expect(taken.index).toBe(1);
  history = addUndo(taken.history, "c", undoStep("c", log), 3, 3);
  expect(await runUndo(taken.entry as UndoEntry)).toBe("failed");
  history = restoreUndo(history, taken.entry as UndoEntry, 4);
  expect(history.map((entry) => entry.key)).toEqual(["a", "b", "c"]);
  expect(await runUndo(taken.entry as UndoEntry)).toBe(true);
  expect(log).toEqual(["b"]);
  const newest = takeUndo(history, 5);
  expect(newest.entry?.key).toBe("c");
  expect(takeUndo(newest.history, 6).entry?.key).toBe("b");
});

it("words a grouped undo by its count once the toast is gone", () => {
  const step = (name: string) => ({
    restored: `Reopened ${name}`,
    groupRestored: (count: number) => `Reopened ${count} tasks`,
    run: () => {},
  });
  let history = addUndo([], "g", step("A"), 0, 1, "g");
  history = addUndo(history, "g", step("B"), 1, 2, "g");
  expect(restoredMessage(takeUndo(history, 2).entry as UndoEntry)).toBe("Reopened 2 tasks");
});

it("runs undos one after another and drops presses waiting when one fails", async () => {
  const queue = createUndoQueue();
  const log: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = queue.push(async () => {
    log.push("start 1");
    await gate;
    log.push("end 1");
    return "failed" as const;
  });
  const second = queue.push(async () => {
    log.push("2");
    return true;
  });
  await Promise.resolve();
  expect(log).toEqual(["start 1"]);
  release();
  expect(await first).toBe("failed");
  expect(await second).toBeUndefined();
  expect(log).toEqual(["start 1", "end 1"]);
  await queue.push(async () => {
    log.push("3");
    return true;
  });
  expect(log).toEqual(["start 1", "end 1", "3"]);
});

it("picks the newest undo when each press's turn comes, and retries a failed one later", async () => {
  const log: string[] = [];
  let fail = true;
  const step = (name: string, wait?: Promise<void>) => ({
    restored: `Restored ${name}`,
    run: async () => {
      await wait;
      log.push(name);
      if (name === "b" && fail) {
        fail = false;
        return "failed" as const;
      }
      return true;
    },
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let history: UndoEntry[] = [];
  history = addUndo(history, "a", step("a"), 0, 1);
  history = addUndo(history, "b", step("b", gate), 1, 2);
  const queue = createUndoQueue();
  const undoOne = () =>
    queue.push(async () => {
      const taken = takeUndo(history, 100);
      if (!taken.entry) return false;
      history = taken.history;
      const result = await runUndo(taken.entry);
      if (result === "failed") history = restoreUndo(history, taken.entry, 100);
      return result;
    });
  const first = undoOne();
  const waiting = undoOne();
  release();
  expect(await first).toBe("failed");
  expect(await waiting).toBeUndefined();
  expect(log).toEqual(["b"]);
  expect(history.map((entry) => entry.key)).toEqual(["a", "b"]);
  expect(await undoOne()).toBe(true);
  expect(log).toEqual(["b", "b"]);
});

it("keeps only the steps not yet undone after a grouped undo partly fails", async () => {
  const log: string[] = [];
  let fail = true;
  const b = {
    restored: "Restored b",
    run: () => {
      log.push("b");
      if (fail) {
        fail = false;
        return "failed" as const;
      }
      return true;
    },
  };
  let history = addUndo([], "g", undoStep("a", log, "a"), 0, 1, "g");
  history = addUndo(history, "g", b, 1, 2, "g");
  history = addUndo(history, "g", undoStep("c", log, "c"), 2, 3, "g");
  const taken = takeUndo(history, 3);
  expect(await runUndo(taken.entry as UndoEntry)).toBe("failed");
  expect(log).toEqual(["c", "b"]);
  expect((taken.entry as UndoEntry).steps.map((item) => item.restored)).toEqual(["Restored a", "Restored b"]);
  history = restoreUndo(taken.history, taken.entry as UndoEntry, 4);
  expect(await runUndo(taken.entry as UndoEntry)).toBe(true);
  expect(log).toEqual(["c", "b", "b", "a"]);
});
