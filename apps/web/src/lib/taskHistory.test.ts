import { describe, expect, it } from "vitest";
import { planCloseTask, planOpenTask } from "./taskHistory";

describe("task pane history", () => {
  it("pushes a new entry when opening a task from a closed pane", () => {
    expect(planOpenTask({ hasTask: false, pushed: false })).toEqual({
      replace: false,
      markPushed: true,
    });
  });

  it("replaces the entry when switching tasks in a pushed pane", () => {
    expect(planOpenTask({ hasTask: true, pushed: true })).toEqual({
      replace: true,
      markPushed: true,
    });
  });

  it("keeps a direct-link pane unpushed when switching tasks inside it", () => {
    expect(planOpenTask({ hasTask: true, pushed: false })).toEqual({
      replace: true,
      markPushed: false,
    });
  });

  it("honours an explicit replace override", () => {
    expect(planOpenTask({ hasTask: true, pushed: true }, { replace: false })).toEqual({
      replace: false,
      markPushed: true,
    });
    expect(planOpenTask({ hasTask: false, pushed: false }, { replace: true })).toEqual({
      replace: true,
      markPushed: false,
    });
  });

  it("closes a pushed pane with one back step", () => {
    expect(planCloseTask({ pushed: true })).toEqual({ method: "back" });
  });

  it("removes the task param in place for a direct-link pane", () => {
    expect(planCloseTask({ pushed: false })).toEqual({ method: "navigate", replace: true });
  });

  it("honours an explicit replace override when closing", () => {
    expect(planCloseTask({ pushed: true }, { replace: false })).toEqual({
      method: "navigate",
      replace: false,
    });
  });
});
