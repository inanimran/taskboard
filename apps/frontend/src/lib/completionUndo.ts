import type { Task } from "@taskboard/client";
import { isApiError } from "../api/client";

export type CompletionUndoCheck =
  { state: "done" } | { state: "skip" } | { state: "failed" } | { state: "error"; error: unknown };

/**
 * Whether Undo may reopen the completed task. A cached task answers directly; an uncached one is asked
 * from the server so a task outside Home's cached lists is not treated as not done.
 */
export async function checkCompletionUndo(
  cached: Pick<Task, "status"> | undefined,
  fetchTask: () => Promise<Pick<Task, "status">>,
): Promise<CompletionUndoCheck> {
  if (cached) return cached.status === "done" ? { state: "done" } : { state: "skip" };
  try {
    const task = await fetchTask();
    return task.status === "done" ? { state: "done" } : { state: "skip" };
  } catch (error) {
    if (isApiError(error) && error.status === 404) return { state: "skip" };
    if (isApiError(error) && (error.status === 0 || error.status >= 500)) return { state: "failed" };
    return { state: "error", error };
  }
}
