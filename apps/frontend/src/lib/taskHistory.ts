export const TASK_PUSHED_STATE_KEY = "tbTaskPushed";

export type TaskHistoryState = {
  /** Whether a task pane is already open on the current entry. */
  hasTask: boolean;
  /** Whether the current entry was pushed just to open the pane. */
  pushed: boolean;
};

export type OpenTaskPlan = {
  replace: boolean;
  /** Whether the entry that holds the open task owns its history entry (so closing goes back). */
  markPushed: boolean;
};

/** Decides how opening or switching a task touches browser history. */
export function planOpenTask(current: TaskHistoryState, options?: { replace?: boolean }): OpenTaskPlan {
  const replace = options?.replace ?? current.hasTask;
  return {
    replace,
    // Switching inside an open pane keeps the entry's ownership: pushed panes stay pushed and a
    // pane opened from a direct link stays replaceable so closing it still lands on its board.
    markPushed: replace ? current.pushed : true,
  };
}

export type CloseTaskPlan = { method: "back" } | { method: "navigate"; replace: boolean };

/** Decides how closing the pane leaves the current task URL. */
export function planCloseTask(current: { pushed: boolean }, options?: { replace?: boolean }): CloseTaskPlan {
  const replace = options?.replace ?? true;
  if (replace && current.pushed) return { method: "back" };
  return { method: "navigate", replace };
}
