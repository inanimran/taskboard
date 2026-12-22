import { useNavigate, useRouter } from "@tanstack/react-router";
import { useCallback } from "react";
import { planCloseTask, planOpenTask, TASK_PUSHED_STATE_KEY } from "./taskHistory";

export { TASK_PUSHED_STATE_KEY } from "./taskHistory";

function locationFlags(location: { search: unknown; state: unknown }): { hasTask: boolean; pushed: boolean } {
  const search = location.search as Record<string, unknown> | undefined;
  const state = location.state as Record<string, unknown> | undefined;
  return {
    hasTask: Boolean(search?.task),
    pushed: Boolean(state?.[TASK_PUSHED_STATE_KEY]),
  };
}

export function useOpenTask() {
  const navigate = useNavigate();
  const router = useRouter();

  const openTask = useCallback(
    (identifier: string, options?: { replace?: boolean; comment?: string }) => {
      const plan = planOpenTask(locationFlags(router.state.location), options);
      void navigate({
        to: ".",
        search: (prev) => {
          const { comment: _removed, ...rest } = prev;
          return options?.comment
            ? { ...rest, task: identifier, comment: options.comment }
            : { ...rest, task: identifier };
        },
        replace: plan.replace,
        state: (prev) => ({ ...prev, [TASK_PUSHED_STATE_KEY]: plan.markPushed }),
      });
    },
    [navigate, router],
  );

  const closeTask = useCallback(
    (options?: { replace?: boolean }) => {
      const plan = planCloseTask(locationFlags(router.state.location), options);
      // A pane opened by a push owns its history entry: going back removes it without leaving a duplicate.
      if (plan.method === "back") {
        window.history.back();
        return;
      }
      void navigate({
        to: ".",
        search: (prev) => {
          const { task: _removed, comment: _removedComment, ...rest } = prev;
          return rest;
        },
        replace: plan.replace,
      });
    },
    [navigate, router],
  );

  return { openTask, closeTask };
}
