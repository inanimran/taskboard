import { useQueryClient } from "@tanstack/react-query";
import type {
  BoardProperty,
  PropertyValue,
  Task,
  TaskDependencyRef,
  TaskPatch,
  UserListItem,
} from "@taskboard/client";
import { currentMe, errorMessage, isApiError } from "../api/client";
import {
  useDeleteTask,
  useMoveTask,
  useRestoreTask,
  useSettings,
  useUpdateDependencies,
  useUpdateLabels,
  useUpdateTask,
} from "../api/hooks";
import { formatPropertyValue } from "../api/hooks/properties";
import { type CachedTask, findTaskInCaches } from "../api/hooks/taskCaches";
import { queryKeys } from "../api/keys";
import { apiOf } from "../api/scope";
import { useMoveToDay } from "../components/home/useMoveToDay";
import { useToast } from "../ui";
import { formatDue, safeTimezone, timeFormatOf } from "./date";
import { formatReminderOffset } from "./reminder";
import { clearedWithDate, sameValue, undoItem, undoPatch } from "./taskUndo";
import { useTaskCompletion } from "./useTaskCompletion";

type Named = Pick<Task, "id" | "identifier" | "title">;
type PropertyTask = Named & Pick<Task, "properties">;
/** One go at a date, in which every valid keystroke is saved: they share a toast and are undone together. */
export type DateEdit = { key: string; before: Pick<Task, "dueAt" | "remindOffset" | "recurrence"> };

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const nameOf = ({ title, identifier }: Named) => title ?? identifier;

/** What keys, menus and the palette do to one task: at once on screen, with Undo in the toast. */
export function useTaskActions() {
  const qc = useQueryClient();
  const { data: settings } = useSettings();
  const { toast, dismiss } = useToast();
  const toggleDone = useTaskCompletion();
  const tz = safeTimezone(settings?.personal.timezone);
  const timeFormat = timeFormatOf(settings?.personal.timeFormat);
  const toDay = useMoveToDay(tz);
  const update = useUpdateTask();
  const move = useMoveTask();
  const updateLabels = useUpdateLabels();
  const updateDependencies = useUpdateDependencies();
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
    toastKey?: string,
  ) => {
    const toastId = toast({
      title,
      ...(toastKey ? { id: toastKey } : {}),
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
  const propertyWords = (task: Named, property: BoardProperty, value: PropertyValue | null | undefined) => {
    const text = formatPropertyValue(property, value, { tz, timeFormat }) || "None";
    const title =
      property.type === "checkbox"
        ? `${value ? "Ticked" : "Unticked"} ${property.name} on ${nameOf(task)}`
        : `${property.name} of ${nameOf(task)}: ${text}`;
    return {
      title,
      problem: `Could not update ${property.name}`,
      undoMessage: `Restored ${property.name} of ${nameOf(task)}`,
    };
  };

  /**
   * What `back` makes of the task as it is now, or null when there is nothing to undo. An agent's change may
   * not have reached this browser yet, so the server is asked as well.
   */
  const takeBack = async <T>(id: string, back: (task: CachedTask) => T | null): Promise<T | null> => {
    const cached = findTaskInCaches(qc, id);
    return cached && back(cached) !== null ? back(await apiOf(qc).tasks.get(id)) : null;
  };

  /**
   * Saves some fields of a task with one Undo, which gives up when the task was deleted or one of them was
   * changed again since, here or by an agent. Changes with the same `edit` count as one.
   */
  const save = (
    task: Named,
    patch: TaskPatch,
    words: { title: string; problem: string; undoMessage: string },
    edit?: DateEdit,
  ): Promise<boolean> => {
    const { id } = task;
    const before = edit?.before ?? findTaskInCaches(qc, id) ?? task;
    const saving = update.mutateAsync({ idOrKey: id, patch });
    if (edit) dismiss(edit.key);
    if (edit && sameValue(patch.dueAt, edit.before.dueAt)) {
      saving.catch(failed(words.problem));
    } else {
      const undo = async () => {
        const saved = await saving;
        const back = await takeBack(id, (current) => undoPatch(patch, before, saved, current));
        if (!back) return false;
        await update.mutateAsync({ idOrKey: id, patch: back });
      };
      run(saving, words.title, undo, words.problem, words.undoMessage, edit?.key);
    }
    return saving.then(
      () => true,
      () => false,
    );
  };

  const assignAssignee = (
    task: Named & Pick<Task, "assigneeId" | "assignee">,
    assigneeId: string | null,
    assignee?: { id: string; username: string } | null,
  ) => {
    const current = findTaskInCaches(qc, task.id) ?? task;
    if (current.assigneeId === assigneeId) return;
    const name = assigneeId
      ? (assignee?.username ??
        (current.assignee?.id === assigneeId ? current.assignee.username : undefined) ??
        qc.getQueryData<UserListItem[]>(queryKeys.users)?.find((user) => user.id === assigneeId)?.username)
      : null;
    void save(
      task,
      { assigneeId },
      {
        title: name ? `Assigned ${nameOf(task)} to ${name}` : `Unassigned ${nameOf(task)}`,
        problem: "Could not change the assignee",
        undoMessage: `Restored the assignee of ${nameOf(task)}`,
      },
    );
  };

  return {
    toggleDone,
    moveToDay: toDay.moveOne,
    /** A date as it was written, maybe with a time; `moveToDay` keeps the time a task has. */
    setDue: (task: Named & Pick<Task, "dueAt">, dueAt: string, edit?: DateEdit) => {
      if (dueAt === task.dueAt) return;
      const words = {
        title: `Moved ${nameOf(task)} to ${formatDue(dueAt, { tz, timeFormat }) ?? dueAt}`,
        problem: "Could not set the date",
        undoMessage: `Restored the date of ${nameOf(task)}`,
      };
      void save(task, { dueAt }, words, edit);
    },
    clearDay: (task: Named, edit?: DateEdit) => {
      // Without a date there is no repeat or reminder either, so Undo brings those back too.
      const current = findTaskInCaches(qc, task.id);
      if (!current?.dueAt) return;
      const words = {
        title: `Cleared the ${clearedWithDate(current)} of ${nameOf(task)}`,
        problem: "Could not clear the date",
        undoMessage: `Restored the ${clearedWithDate(current)} of ${nameOf(task)}`,
      };
      void save(task, { dueAt: null }, words, edit);
    },
    setReminder: (task: Named & Pick<Task, "remindOffset">, remindOffset: number | null) => {
      if (remindOffset === task.remindOffset) return;
      const label = remindOffset === null ? "None" : capitalized(formatReminderOffset(remindOffset));
      void save(
        task,
        { remindOffset },
        {
          title: `Reminder of ${nameOf(task)}: ${label}`,
          problem: "Could not set the reminder",
          undoMessage: `Restored the reminder of ${nameOf(task)}`,
        },
      );
    },
    setRepeat: (task: Named & Pick<Task, "recurrence">, recurrence: string | null) => {
      if (sameValue(recurrence, task.recurrence)) return;
      void save(
        task,
        { recurrence },
        {
          title: `Repeat of ${nameOf(task)}: ${capitalized(recurrence ?? "none")}`,
          problem: "Could not set the repeat",
          undoMessage: `Restored the repeat of ${nameOf(task)}`,
        },
      );
    },
    setAssignee: assignAssignee,
    /** `I`: assign to me, or unassign when it is already mine. */
    assignToMe: (task: Named & Pick<Task, "assigneeId" | "assignee">) => {
      const me = currentMe()?.user;
      if (!me) return;
      const current = findTaskInCaches(qc, task.id) ?? task;
      if (current.assigneeId === me.id) assignAssignee(task, null);
      else assignAssignee(task, me.id, { id: me.id, username: me.username });
    },
    setPriority: (task: Named & Pick<Task, "priority">, priority: Task["priority"], label: string) => {
      if (priority === task.priority) return;
      void save(
        task,
        { priority },
        {
          title: `Priority of ${nameOf(task)}: ${label}`,
          problem: "Could not set the priority",
          undoMessage: `Restored the priority of ${nameOf(task)}`,
        },
      );
    },
    /** Resolves to whether the value is saved. */
    setProperty: (
      task: PropertyTask,
      property: BoardProperty,
      value: PropertyValue | null,
    ): Promise<boolean> => {
      const current = findTaskInCaches(qc, task.id) ?? task;
      if (sameValue(value, current.properties?.[property.id])) return Promise.resolve(true);
      return save(task, { properties: { [property.id]: value } }, propertyWords(task, property, value));
    },
    /** Offers Undo for a value that an editor saved by itself. */
    propertySaved: (before: PropertyTask, saved: Task, property: BoardProperty) => {
      const value = saved.properties?.[property.id] as PropertyValue | undefined;
      if (sameValue(value, before.properties?.[property.id])) return;
      const { title, problem, undoMessage } = propertyWords(saved, property, value);
      const undo = async () => {
        const patch = { properties: { [property.id]: value ?? null } };
        const back = await takeBack(saved.id, (current) => undoPatch(patch, before, saved, current));
        if (!back) return false;
        await update.mutateAsync({ idOrKey: saved.id, patch: back });
      };
      run(Promise.resolve(saved), title, undo, problem, undoMessage);
    },
    setLabel: (task: Named & Pick<Task, "labels">, label: Task["labels"][number], on: boolean) => {
      const { id } = task;
      const current = findTaskInCaches(qc, id) ?? task;
      const next = undoItem(current.labels, label, !on);
      if (!next) return;
      const had = new Set(current.labels.map(({ id: labelId }) => labelId));
      const has = new Set(next.map(({ id: labelId }) => labelId));
      const added = next.filter(({ id: labelId }) => !had.has(labelId)).map(({ id: labelId }) => labelId);
      const removed = current.labels
        .filter(({ id: labelId }) => !has.has(labelId))
        .map(({ id: labelId }) => labelId);
      if (!added.length && !removed.length) return;
      const send = (
        patch: Pick<TaskPatch, "addLabelIds" | "removeLabelIds">,
        optimisticLabels: Task["labels"],
      ) => updateLabels.mutateAsync({ idOrKey: id, patch, optimisticLabels });
      run(
        send(
          {
            ...(added.length ? { addLabelIds: added } : {}),
            ...(removed.length ? { removeLabelIds: removed } : {}),
          },
          next,
        ),
        on
          ? `Added the label ${label.name} to ${nameOf(task)}`
          : `Removed the label ${label.name} from ${nameOf(task)}`,
        async () => {
          const back = await takeBack(id, ({ labels }) => undoItem(labels, label, on));
          if (!back) return false;
          await send(on ? { removeLabelIds: [label.id] } : { addLabelIds: [label.id] }, back);
        },
        "Could not update the labels",
        `Restored the labels of ${nameOf(task)}`,
      );
    },
    addDependency: (task: Named & Pick<Task, "dependsOn">, dep: TaskDependencyRef) => {
      const { id } = task;
      const next = undoItem((findTaskInCaches(qc, id) ?? task).dependsOn, dep, false);
      if (!next) return;
      run(
        updateDependencies.mutateAsync({
          idOrKey: id,
          patch: { addDependsOn: [dep.id] },
          optimisticDependsOn: next,
        }),
        `Added the dependency on ${dep.identifier}`,
        async () => {
          const back = await takeBack(id, ({ dependsOn }) => undoItem(dependsOn, dep, true));
          if (!back) return false;
          await updateDependencies.mutateAsync({
            idOrKey: id,
            patch: { removeDependsOn: [dep.id] },
            optimisticDependsOn: back,
          });
        },
        "Could not add the dependency",
        `Removed the dependency on ${dep.identifier}`,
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
        async () => {
          const back = await takeBack(id, (current) =>
            current.stageId === stageId ? { stageId: before } : null,
          );
          if (!back) return false;
          await move.mutateAsync({ idOrKey: id, move: { ...back, position }, predictedPosition: position });
        },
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
