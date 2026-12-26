import { useQueryClient } from "@tanstack/react-query";
import type { Task } from "@taskboard/client";
import { errorMessage, isApiError } from "../api/client";
import { useDeleteTask, useMoveTask, useRestoreTask, useSettings, useUpdateTask } from "../api/hooks";
import { findTaskInCaches } from "../api/hooks/taskCaches";
import { useMoveToDay } from "../components/home/useMoveToDay";
import { useToast } from "../ui";
import { formatDue, safeTimezone, timeFormatOf } from "./date";
import { useTaskCompletion } from "./useTaskCompletion";

type Named = Pick<Task, "id" | "identifier" | "title">;
const nameOf = ({ title, identifier }: Named) => title ?? identifier;

/** What keys, menus and the palette do to one task: at once on screen, with Undo in the toast. */
export function useTaskActions() {
  const qc = useQueryClient();
  const { data: settings } = useSettings();
  const { toast, dismiss } = useToast();
  const toggleDone = useTaskCompletion();
  const tz = safeTimezone(settings?.timezone);
  const timeFormat = timeFormatOf(settings?.timeFormat);
  const toDay = useMoveToDay(tz);
  const update = useUpdateTask();
  const move = useMoveTask();
  const remove = useDeleteTask();
  const restore = useRestoreTask();

  const failed = (title: string) => (error: unknown) =>
    toast({
      title,
      description: errorMessage(error),
      variant: "danger",
      group: {
        key: `failed:${title}`,
        title: (count) => (count > 1 ? `${title} (${count})` : title),
      },
    });

  /** Runs a change with its toast. `undo` starts once the change itself has reached the server. */
  const run = (
    change: Promise<unknown>,
    title: string,
    undo: () => Promise<unknown>,
    problem: string,
    undoMessage?: string,
  ) => {
    const toastId = toast({
      title,
      ...(undoMessage ? { undoMessage } : {}),
      action: {
        label: "Undo",
        onClick: async () => {
          try {
            await change;
          } catch {
            return false;
          }
          try {
            const result = await undo();
            if (result === false) return false;
            if (result === "failed") return "failed";
            return true;
          } catch (error) {
            if (isApiError(error) && error.status === 404) return false;
            if (isApiError(error) && (error.status === 0 || error.status >= 500)) return "failed";
            failed("Could not undo")(error);
            return false;
          }
        },
      },
    });
    change.catch((error: unknown) => {
      dismiss(toastId);
      failed(problem)(error);
    });
  };
  const unlessExists = (id: string, undo: () => Promise<unknown>) =>
    findTaskInCaches(qc, id) ? undo().then(() => true) : Promise.resolve(false);
  /** Undo gives up when the task was deleted or changed again since, here or by an agent. */
  const unlessChanged = <K extends "priority" | "stageId">(
    id: string,
    field: K,
    value: Task[K],
    undo: () => Promise<unknown>,
  ) => {
    const current = findTaskInCaches(qc, id);
    return !current || current[field] !== value ? Promise.resolve(false) : undo().then(() => true);
  };

  return {
    toggleDone,
    moveToDay: toDay.moveOne,
    /** A date as it was written, maybe with a time; `moveToDay` keeps the time a task has. */
    setDue: (task: Named & Pick<Task, "dueAt">, dueAt: string) => {
      const { id, dueAt: before } = task;
      if (dueAt === before) return;
      run(
        update.mutateAsync({ idOrKey: id, patch: { dueAt } }),
        `Moved ${nameOf(task)} to ${formatDue(dueAt, { tz, timeFormat }) ?? dueAt}`,
        () => unlessExists(id, () => update.mutateAsync({ idOrKey: id, patch: { dueAt: before } })),
        "Could not set the date",
        `Restored the date of ${nameOf(task)}`,
      );
    },
    clearDay: (task: Named) => {
      const { id } = task;
      // Without a date there is no repeat or reminder either, so Undo brings those back too.
      const { dueAt, recurrence, remindOffset } = findTaskInCaches(qc, id) ?? {};
      if (!dueAt) return;
      run(
        update.mutateAsync({ idOrKey: id, patch: { dueAt: null } }),
        `Cleared the date of ${nameOf(task)}`,
        () =>
          unlessExists(id, () =>
            update.mutateAsync({ idOrKey: id, patch: { dueAt, recurrence, remindOffset } }),
          ),
        "Could not clear the date",
        `Restored the date of ${nameOf(task)}`,
      );
    },
    setPriority: (task: Named & Pick<Task, "priority">, priority: Task["priority"], label: string) => {
      const { id, priority: before } = task;
      if (priority === before) return;
      run(
        update.mutateAsync({ idOrKey: id, patch: { priority } }),
        `Priority of ${nameOf(task)}: ${label}`,
        () =>
          unlessChanged(id, "priority", priority, () =>
            update.mutateAsync({ idOrKey: id, patch: { priority: before } }),
          ),
        "Could not set the priority",
        `Restored the priority of ${nameOf(task)}`,
      );
    },
    setStage: (task: Named & Pick<Task, "stageId">, stageId: string, stageName: string) => {
      const { id, stageId: before } = task;
      if (stageId === before) return;
      const { position: at = Number.MAX_SAFE_INTEGER } = findTaskInCaches(qc, id) ?? {};
      // Still being moved there by an earlier change, so its place isn't known.
      const position = at === Number.MAX_SAFE_INTEGER ? undefined : at;
      run(
        move.mutateAsync({ idOrKey: id, move: { stageId } }),
        `Moved ${nameOf(task)} to ${stageName}`,
        () =>
          unlessChanged(id, "stageId", stageId, () =>
            move.mutateAsync({
              idOrKey: id,
              move: { stageId: before, position },
              predictedPosition: position,
            }),
          ),
        "Could not move the task",
        `Restored the stage of ${nameOf(task)}`,
      );
    },
    remove: (task: Named, onRestored?: () => void) =>
      run(
        remove.mutateAsync(task.id),
        `Deleted ${nameOf(task)}`,
        () =>
          findTaskInCaches(qc, task.id)
            ? Promise.resolve(false)
            : restore
                .mutateAsync(task.id)
                .then(onRestored)
                .then(() => true),
        "Could not delete the task",
        `Restored ${nameOf(task)}`,
      ),
  };
}

export type TaskActions = ReturnType<typeof useTaskActions>;
