import { expect, it } from "vitest";
import type { MotionKind } from "./motion";
import { type Lists, plainView, type Settleable, type SettledView, settle } from "./settling";

const task = (id: string, parentTaskId: string | null = null): Settleable => ({
  id,
  parentTaskId,
  status: "open",
});
const lists = (shape: Record<string, string[]>): Lists<Settleable> =>
  Object.fromEntries(Object.entries(shape).map(([key, ids]) => [key, ids.map((id) => task(id))]));
const step = (
  view: SettledView<Settleable>,
  next: Lists<Settleable>,
  notes: Record<string, MotionKind> = {},
  { now = 0, heldUntil = Number.POSITIVE_INFINITY } = {},
) =>
  settle(view, next, {
    noteOf: (id) => (notes[id] ? { kind: notes[id], seq: 1, at: 0 } : undefined),
    now,
    heldUntil,
  });
const read = (view: SettledView<Settleable>, key = "a") =>
  view.shown[key]?.map(({ item, state }) => (state ? `${item.id}:${state}` : item.id));

const before = plainView(lists({ a: ["1", "2", "3"], b: ["4"] }));

it("shows fetched data at once", () => {
  const view = step(before, lists({ a: ["3", "1"], b: ["2", "4"] }));
  expect([read(view), read(view, "b"), view.tinted.size]).toEqual([["3", "1"], ["2", "4"], 0]);
});

it("holds finished rows in place until they are released together, then lets them into their new list", () => {
  let view = step(before, lists({ a: ["2", "3"], b: ["1", "4"] }), { "1": "complete" });
  view = step(view, lists({ a: ["3"], b: ["2", "1", "4"] }), { "2": "complete" });
  expect([read(view), read(view, "b")]).toEqual([["1:held", "2:held", "3"], ["4"]]);
  expect(view.shown.a?.[0]?.item.status).toBe("done");
  const next = lists({ a: ["3"], b: ["2", "1", "4"] });
  view = step(view, next, {}, { now: 600, heldUntil: 600 });
  expect(read(view)).toEqual(["1:closing", "2:closing", "3"]);
  expect(read(view, "b")).toEqual(["2:opening", "1:opening", "4"]);
  view = step(view, next, {}, { now: 900, heldUntil: 600 });
  expect([read(view), read(view, "b")]).toEqual([["3"], ["2", "1", "4"]]);
});

it("takes a held row back when it is undone", () => {
  const held = step(before, lists({ a: ["1", "3"], b: ["4"] }), { "2": "complete" });
  expect(read(step(held, lists({ a: ["1", "2", "3"], b: ["4"] }), { "2": "move" }))).toEqual(["1", "2", "3"]);
});

it("closes the old row of a moved task while the new one opens with a tint", () => {
  const view = step(before, lists({ a: ["1", "3"], b: ["4", "2"] }), { "2": "move" });
  expect([read(view), read(view, "b")]).toEqual([
    ["1", "2:closing", "3"],
    ["4", "2:opening"],
  ]);
  expect(view.moves).toEqual([{ id: "2", kind: "move", from: "a", to: "b" }]);
  expect([...view.tinted.keys()]).toEqual(["2"]);
});

it("only tints what was dropped or what is too much to follow", () => {
  const dropped = step(before, lists({ a: ["1", "3"], b: ["4", "2"] }), { "2": "drop" });
  expect([read(dropped), read(dropped, "b"), dropped.moves]).toEqual([["1", "3"], ["4", "2"], []]);
  const ids = Array.from({ length: 25 }, (_, index) => `n${index}`);
  const notes = Object.fromEntries(ids.map((id) => [id, "move" as const]));
  const many = step(plainView(lists({ a: ids, b: [] })), lists({ a: [], b: ids }), notes);
  expect([read(many), read(many, "b"), many.tinted.size]).toEqual([[], ids, 25]);
});

it("lets subtasks leave with the task they belong to", () => {
  const view = step(
    plainView({ a: [task("p"), task("c", "p"), task("x", "y")] }),
    { a: [] },
    { p: "complete" },
  );
  expect(read(view)).toEqual(["p:held", "c:held"]);
});
