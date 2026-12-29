import { useQueryClient } from "@tanstack/react-query";
import type { Task } from "@taskboard/client";
import { useCallback, useRef } from "react";
import { errorMessage, isApiError, onAccountChange, onSignOut } from "../api/client";
import { useCompleteTask, useReopenTask } from "../api/hooks";
import { findTaskInCaches } from "../api/hooks/taskCaches";
import { apiOf } from "../api/scope";
import { useToast } from "../ui";
import { checkCompletionUndo } from "./completionUndo";

/** The second click of a double click must not take the first one back. */
const DOUBLE_CLICK_MS = 300;
let last = { id: "", at: 0 };
const clearLast = () => {
  last = { id: "", at: 0 };
};
onAccountChange(clearLast);
onSignOut(clearLast);

/** Completes or reopens a task with the usual Undo toast for a completion. */
export function useTaskCompletion() {
  const qc = useQueryClient();
  const complete = useCompleteTask();
  const reopen = useReopenTask();
  const { toast, dismiss } = useToast();

  const failed = (title: string, key: string, manyTitle: (count: number) => string) => (error: unknown) =>
    toast({
      title,
      description: errorMessage(error),
      variant: "danger",
      group: { key, title: manyTitle },
    });

  return (task: Pick<Task, "id" | "identifier" | "title">, nextDone: boolean) => {
    if (last.id === task.id && Date.now() - last.at < DOUBLE_CLICK_MS) return;
    last = { id: task.id, at: Date.now() };
    if (!nextDone) {
      reopen
        .mutateAsync({ idOrKey: task.id })
        .catch(
          failed("Could not reopen the task", "failed:reopen", (count) => `Could not reopen ${count} tasks`),
        );
      return;
    }
    const completion = complete.mutateAsync({ idOrKey: task.id });
    const toastId = toast({
      title: `Completed ${task.title ?? task.identifier}`,
      group: {
        key: "completed",
        title: (count) => `Completed ${count} tasks`,
        undoTitle: (count) => `Reopened ${count} tasks`,
      },
      undoMessage: `Reopened ${task.title ?? task.identifier}`,
      action: {
        label: "Undo",
        onClick: async () => {
          last = { id: "", at: 0 };
          let result: Awaited<typeof completion>;
          try {
            result = await completion;
          } catch {
            return false;
          }
          const check = await checkCompletionUndo(findTaskInCaches(qc, task.id), () =>
            apiOf(qc).tasks.get(task.id),
          );
          if (check.state === "skip") return false;
          if (check.state === "failed") return "failed";
          if (check.state === "error") {
            failed(
              "Could not undo",
              "failed:complete-undo",
              (count) => `Could not undo ${count} completions`,
            )(check.error);
            return false;
          }
          try {
            await reopen.mutateAsync({
              idOrKey: task.id,
              opts: { ids: result.completedIds, undoCompletion: true },
            });
            return true;
          } catch (error) {
            if (isApiError(error) && error.status === 404) return false;
            if (isApiError(error) && (error.status === 0 || error.status >= 500)) return "failed";
            failed(
              "Could not undo",
              "failed:complete-undo",
              (count) => `Could not undo ${count} completions`,
            )(error);
            return false;
          }
        },
      },
    });
    completion.catch((error: unknown) => {
      dismiss(toastId);
      failed(
        "Could not complete the task",
        "failed:complete",
        (count) => `Could not complete ${count} tasks`,
      )(error);
    });
  };
}

/** The same action with an identity that never changes, for one owner to hand to many memoized rows. */
export function useStableTaskCompletion() {
  const toggle = useTaskCompletion();
  const latest = useRef(toggle);
  latest.current = toggle;
  return useCallback<typeof toggle>((task, nextDone) => latest.current(task, nextDone), []);
}
