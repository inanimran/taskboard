import { expect, it } from "vitest";
import { planCloseTask, planOpenTask } from "./taskHistory";

it("closes a pushed pane with one back step, also after switching tasks in it", () => {
  expect(planOpenTask({ hasTask: false, pushed: false })).toEqual({ replace: false, markPushed: true });
  expect(planOpenTask({ hasTask: true, pushed: true })).toEqual({ replace: true, markPushed: true });
  expect(planCloseTask({ pushed: true })).toEqual({ method: "back" });
});

it("never sends the browser back from a pane opened by a direct link", () => {
  expect(planOpenTask({ hasTask: true, pushed: false })).toEqual({ replace: true, markPushed: false });
  expect(planOpenTask({ hasTask: false, pushed: false }, { replace: true }).markPushed).toBe(false);
  expect(planCloseTask({ pushed: false })).toEqual({ method: "navigate", replace: true });
});
