import { expect, it } from "vitest";
import { HINTS, keyOf, needsHints, TASK_ACTIONS, TASK_KEYS, type TaskPlace, worksIn } from "./taskKeys";

const PLACES: TaskPlace[] = ["home", "board", "list", "calendar", "pane"];

it("gives no key two meanings", () => {
  const all = TASK_ACTIONS.flatMap((action) => [...TASK_KEYS[action].keys]);
  expect(new Set(all).size).toBe(all.length);
});

it("only teaches keys that work on the page", () => {
  for (const place of PLACES) {
    if (place === "pane") continue;
    expect(HINTS[place]).toHaveLength(4);
    expect(HINTS[place].every(({ action }) => worksIn(action, place) && keyOf(action))).toBe(true);
  }
});

it("stops teaching once every key of the line was used five times", () => {
  const used = Object.fromEntries(HINTS.home.map(({ action }) => [action, 5]));
  expect(needsHints("home", { ...used, complete: 4 })).toBe(true);
  expect(needsHints("home", used)).toBe(false);
});
