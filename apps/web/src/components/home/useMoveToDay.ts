import { useQueryClient } from "@tanstack/react-query";
import type { Task } from "@taskboard/client";
import { useCallback, useRef } from "react";
import { errorMessage, isApiError } from "../../api/client";
import { useMoveDueDates, useUpdateTask } from "../../api/hooks";
import { findTaskInCaches } from "../../api/hooks/taskCaches";
import { useToast } from "../../ui";
import { dayInSentence, dueOnDay } from "./homeDates";

type Datable = Pick<Task, "id" | "identifier" | "title" | "dueAt">;

/** Changes the day of one task or many, at once on screen and with one Undo for a run of them. */
export function useMoveToDay(tz: string) {
  const qc = useQueryClient();
  const update = useUpdateTask();
  const many = useMoveDueDates();
  const { toast, dismiss } = useToast();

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

  const moveOne = (task: Datable, day: string) => {
    const now = new Date();
    const dueAt = dueOnDay(task.dueAt, day, now, tz);
    if (dueAt === task.dueAt) return;
    const { id, dueAt: before } = task;
    const moving = update.mutateAsync({ idOrKey: id, patch: { dueAt } });
    const where = dayInSentence(day, now, tz);
    const toastId = toast({
      title: `Moved ${task.title ?? task.identifier} to ${where}`,
      group: {
        key: `moved:${day}`,
        title: (count) => `Moved ${count} tasks to ${where}`,
        undoTitle: (count) => `Moved ${count} tasks back`,
      },
      undoMessage: `Moved ${task.title ?? task.identifier} back`,
      action: {
        label: "Undo",
        onClick: async () => {
          try {
            await moving;
          } catch {
            return false;
          }
          // Moved again since, here or by an agent: that date is newer than this one.
          const current = findTaskInCaches(qc, id);
          if (!current || current.dueAt !== dueAt) return false;
          try {
            await update.mutateAsync({ idOrKey: id, patch: { dueAt: before } });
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
    moving.catch((error: unknown) => {
      dismiss(toastId);
      failed("Could not move the task")(error);
    });
  };

  const moveMany = (tasks: Datable[], day: string) => {
    const [first] = tasks;
    if (!first) return;
    if (tasks.length === 1) return moveOne(first, day);
    const now = new Date();
    const moves = tasks.map(({ id, dueAt }) => ({ id, dueAt: dueOnDay(dueAt, day, now, tz) }));
    const before = tasks.map(({ id, dueAt }) => ({ id, dueAt }));
    const moving = many.move(moves);
    const toastId = toast({
      title: `Moved ${tasks.length} tasks to ${dayInSentence(day, now, tz)}`,
      undoMessage: `Moved ${tasks.length} tasks back`,
      duration: 8000,
      action: {
        label: "Undo",
        onClick: async () => {
          let batchIds: string[];
          try {
            batchIds = await moving;
          } catch {
            return false;
          }
          try {
            await many.undo(before, batchIds);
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
    moving.catch((error: unknown) => {
      dismiss(toastId);
      failed("Could not move the tasks")(error);
    });
  };

  const latest = useRef({ moveOne, moveMany });
  latest.current = { moveOne, moveMany };
  return {
    moveOne: useCallback((task: Datable, day: string) => latest.current.moveOne(task, day), []),
    moveMany: useCallback((tasks: Datable[], day: string) => latest.current.moveMany(tasks, day), []),
  };
}
