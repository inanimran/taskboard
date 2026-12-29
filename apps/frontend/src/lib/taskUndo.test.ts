import { expect, it } from "vitest";
import { clearedWithDate, sameValue, undoItem, undoPatch } from "./taskUndo";

const DAY = "2026-12-26";
const LATER = "2026-12-28";

it("puts a field back only while it still holds what was set", () => {
  const change = [{ priority: "high" }, { priority: "low" }, { priority: "high" }] as const;
  expect(undoPatch(...change, { priority: "high" })).toEqual({ priority: "low" });
  expect(undoPatch(...change, { priority: "normal" })).toBeNull();
});

it("brings back the repeat and the reminder that a cleared date took along", () => {
  const before = { dueAt: DAY, recurrence: "daily", remindOffset: 0 };
  const saved = { dueAt: null, recurrence: null, remindOffset: null };
  expect(undoPatch({ dueAt: null }, before, saved, saved)).toEqual(before);
  expect(undoPatch({ dueAt: null }, before, saved, { ...saved, dueAt: LATER })).toBeNull();
});

it("leaves a new date alone once someone gave it a repeat or a reminder", () => {
  const saved = { dueAt: DAY, recurrence: null, remindOffset: null };
  expect(undoPatch({ dueAt: DAY }, { dueAt: null }, saved, saved)).toEqual({ dueAt: null });
  expect(undoPatch({ dueAt: DAY }, { dueAt: null }, saved, { ...saved, remindOffset: 15 })).toBeNull();
  const moved = undoPatch({ dueAt: DAY }, { dueAt: LATER }, saved, { ...saved, remindOffset: 15 });
  expect(moved).toEqual({ dueAt: LATER });
});

it("brings no reminder or repeat back to a task that lost its date since", () => {
  const saved = { dueAt: DAY, remindOffset: null };
  const change = [{ remindOffset: null }, { dueAt: DAY, remindOffset: 15 }, saved] as const;
  expect(undoPatch(...change, saved)).toEqual({ remindOffset: 15 });
  expect(undoPatch(...change, { dueAt: null, remindOffset: null })).toBeNull();
});

it("undoes one custom property and leaves the others alone", () => {
  const saved = { properties: { a: ["x", "y"], b: 1 } };
  const patch = { properties: { a: ["x", "y"] } };
  const current = { properties: { a: ["y", "x"], b: 2 } };
  expect(undoPatch(patch, { properties: { b: 1 } }, saved, current)).toEqual({ properties: { a: null } });
  expect(undoPatch(patch, {}, saved, { properties: { a: ["x"] } })).toBeNull();
});

it("undoes one label or dependency and keeps those that came since", () => {
  const [bug, idea] = [{ id: "bug" }, { id: "idea" }];
  expect(undoItem([bug, idea], bug, true)).toEqual([idea]);
  expect(undoItem([idea], bug, false)).toEqual([idea, bug]);
  expect(undoItem([idea], bug, true)).toBeNull();
  expect(undoItem([bug], bug, false)).toBeNull();
});

it("tells an empty value from an unticked box and a zero", () => {
  expect(sameValue(undefined, [])).toBe(true);
  expect(sameValue(false, null)).toBe(false);
  expect(sameValue(0, null)).toBe(false);
});

it("names everything that goes with a date", () => {
  expect(clearedWithDate({})).toBe("date");
  expect(clearedWithDate({ remindOffset: 0 })).toBe("date and reminder");
  expect(clearedWithDate({ recurrence: "daily", remindOffset: 15 })).toBe("date, repeat and reminder");
});

it("puts the assignee back only while nobody changed it since", () => {
  expect(
    undoPatch({ assigneeId: "u2" }, { assigneeId: "u1" }, { assigneeId: "u2" }, { assigneeId: "u2" }),
  ).toEqual({
    assigneeId: "u1",
    undo: { assigneeId: "u2" },
  });
  expect(
    undoPatch({ assigneeId: "u2" }, { assigneeId: null }, { assigneeId: "u2" }, { assigneeId: "u2" }),
  ).toEqual({
    assigneeId: null,
    undo: { assigneeId: "u2" },
  });
  expect(
    undoPatch({ assigneeId: "u2" }, { assigneeId: "u1" }, { assigneeId: "u2" }, { assigneeId: "u3" }),
  ).toBeNull();
});
