import type { Task } from "@taskboard/client";
import { useCallback, useRef } from "react";
import { errorMessage } from "../api/client";
import { useCompleteTask, useReopenTask } from "../api/hooks";
import { useToast } from "../ui";

/** The second click of a double click must not take the first one back. */
const DOUBLE_CLICK_MS = 300;
let last = { id: "", at: 0 };

/** Completes or reopens a task with the usual Undo toast for a completion. */
export function useTaskCompletion() {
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
    let undone = false;
    const completion = complete.mutateAsync({ idOrKey: task.id });
    const toastId = toast({
      title: `Completed ${task.title ?? task.identifier}`,
      group: { key: "completed", title: (count) => `Completed ${count} tasks` },
      action: {
        label: "Undo",
        onClick: () => {
          undone = true;
          last = { id: "", at: 0 };
          completion
            .then((result) =>
              reopen.mutateAsync({
                idOrKey: task.id,
                opts: { ids: result.completedIds, undoCompletion: true },
              }),
            )
            .catch(
              failed(
                "Could not undo",
                "failed:complete-undo",
                (count) => `Could not undo ${count} completions`,
              ),
            );
        },
      },
    });
    completion.catch((error: unknown) => {
      dismiss(toastId);
      if (!undone) {
        failed(
          "Could not complete the task",
          "failed:complete",
          (count) => `Could not complete ${count} tasks`,
        )(error);
      }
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
