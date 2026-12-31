import {
  type QueryClient,
  type UseMutationResult,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  CompleteOptions,
  NewTask,
  Task,
  TaskAssigneeRef,
  TaskMove,
  TaskPatch,
  TaskQuery,
  TaskReopenInput,
  TaskReorderInput,
  UserListItem,
} from "@taskboard/client";
import { composeDueAt, safeTimezone, splitDue } from "../../lib/date";
import { type MotionKind, noteMotion } from "../../lib/motion";
import { currentMe, recoverInterval } from "../client";
import { queryKeys } from "../keys";
import { expectReorder } from "../ownEvents";
import { subtasksQuery, taskQuery } from "../queries";
import { apiOf } from "../scope";
import { mergePropertyPatch } from "./properties";
import { useSettings } from "./settings";
import {
  addProgress,
  adjustBoardCounts,
  type CachedTask,
  dropDeletedTask,
  findTaskInCaches,
  invalidateTaskViews,
  matchesTask,
  removeTask,
} from "./taskCaches";
import {
  beginTaskWrite,
  commitCompleted,
  commitNewTask,
  commitTask,
  endTaskWrite,
  predictDependencyNeighbors,
  predictStatus,
  predictTask,
  rollBackTaskWrite,
  type TaskWrite,
} from "./taskWrites";

export function useTasks(query?: TaskQuery, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: queryKeys.tasks(query),
    queryFn: ({ client }) => apiOf(client).tasks.list(query),
    enabled: options?.enabled ?? true,
    // Search results pile up per keystroke; don't keep them as long as the rest.
    gcTime: 5 * 60_000,
  });
}

/**
 * One task. Until the server answers, `data` can be a placeholder built from a cached card.
 *
 * WARNING: a placeholder has NO notes. While `isPlaceholderData` is true, `data.notes` is null because
 * it is unknown, not because it is empty (`data.hasNotes` says whether there are any). Don't show or
 * edit notes then: saving them would overwrite the real ones.
 */
export function useTask(idOrKey: string | null | undefined) {
  const qc = useQueryClient();
  return useQuery({
    ...taskQuery(qc, idOrKey ?? ""),
    enabled: Boolean(idOrKey),
    refetchInterval: recoverInterval,
    placeholderData: (): (Task & { hasNotes?: boolean }) | undefined => {
      const cached = idOrKey ? findTaskInCaches(qc, idOrKey) : undefined;
      return cached && { ...cached, notes: null };
    },
  });
}

export function useTaskSubtasks(idOrKey: string | null | undefined) {
  return useQuery({ ...subtasksQuery(idOrKey ?? ""), enabled: Boolean(idOrKey) });
}

export function useTaskBreadcrumb(idOrKey: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.taskBreadcrumb(idOrKey ?? ""),
    queryFn: ({ client }) => apiOf(client).tasks.breadcrumb(idOrKey as string),
    enabled: Boolean(idOrKey),
  });
}

export function useCreateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ idempotencyKey, ...input }: NewTask & { idempotencyKey?: string }) =>
      apiOf(qc).tasks.create(input, { idempotencyKey }),
    onSuccess: (created) => endTaskWrite(qc, undefined, !commitNewTask(qc, created)),
    onError: () => invalidateTaskViews(qc),
  });
}

/**
 * A mutation that changes one task and answers with it: `predict` shows the expected result at once,
 * the answer replaces it everywhere, and a failure puts the task back and refetches. `motion` is how the
 * task may leave one list for another.
 */
function useTaskWrite<TVars extends { idOrKey: string; motion?: MotionKind }>(
  send: (vars: TVars, qc: QueryClient) => Promise<Task>,
  predict: (task: CachedTask, vars: TVars, qc: QueryClient) => CachedTask,
): UseMutationResult<Task, Error, TVars, TaskWrite> {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars) => send(vars, qc),
    onMutate: (vars) => {
      const write = beginTaskWrite(qc, vars.idOrKey);
      if (write.before) {
        noteMotion(write.key, vars.motion ?? "move");
        const predicted = { ...predict(write.before, vars, qc), updatedAt: new Date().toISOString() };
        predictTask(qc, write, predicted);
        predictDependencyNeighbors(qc, write, predicted);
      }
      return write;
    },
    onError: (error, _vars, write) => rollBackTaskWrite(qc, write, error),
    onSettled: (task, _error, _vars, write) =>
      endTaskWrite(qc, write, !(task && write && commitTask(qc, task, write))),
  });
}

/** A task that changes column goes to the end of the new one, as on the server. */
const movedTo = (task: CachedTask, { boardId, stageId }: Pick<TaskPatch, "boardId" | "stageId">) => {
  const next = { boardId: boardId ?? task.boardId, stageId: stageId === undefined ? task.stageId : stageId };
  const moved = next.boardId !== task.boardId || next.stageId !== task.stageId;
  return moved ? { ...next, position: Number.MAX_SAFE_INTEGER } : {};
};

function predictedAssignee(
  task: CachedTask,
  assigneeId: string | null,
  qc: QueryClient,
): Pick<Task, "assigneeId" | "assignee" | "assignedAt" | "assignedBy" | "assignmentSeenAt"> {
  if (assigneeId === task.assigneeId) {
    return {
      assigneeId: task.assigneeId,
      assignee: task.assignee,
      assignedAt: task.assignedAt,
      assignedBy: task.assignedBy,
      assignmentSeenAt: task.assignmentSeenAt,
    };
  }
  if (!assigneeId) {
    return {
      assigneeId: null,
      assignee: null,
      assignedAt: null,
      assignedBy: null,
      assignmentSeenAt: null,
    };
  }
  const users = qc.getQueryData<UserListItem[]>(queryKeys.users) ?? [];
  const listed = users.find((user) => user.id === assigneeId);
  const me = currentMe()?.user;
  const previous = task.assignee?.id === assigneeId ? task.assignee : null;
  const assignee: TaskAssigneeRef = listed
    ? { id: listed.id, username: listed.username, disabled: listed.disabled }
    : previous
      ? previous
      : { id: assigneeId, username: "…", disabled: false };
  const nowIso = new Date().toISOString();
  return {
    assigneeId,
    assignee,
    assignedAt: nowIso,
    assignedBy: me?.username ?? null,
    assignmentSeenAt: me?.id === assigneeId ? nowIso : null,
  };
}

export function useUpdateTask() {
  return useTaskWrite(
    ({ idOrKey, patch }: { idOrKey: string; patch: TaskPatch; motion?: MotionKind }, qc) =>
      apiOf(qc).tasks.update(idOrKey, patch),
    (t, { patch }, qc) => {
      const nextDue = patch.dueAt !== undefined ? (patch.dueAt ?? null) : t.dueAt;
      return {
        ...t,
        ...(patch.title !== undefined ? { title: patch.title ?? null } : {}),
        ...(patch.notes !== undefined ? { notes: patch.notes ?? null } : {}),
        ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
        ...(patch.dueAt !== undefined ? { dueAt: nextDue, dueHasTime: nextDue?.includes("T") ?? false } : {}),
        ...(patch.remindOffset !== undefined ? { remindOffset: patch.remindOffset ?? null } : {}),
        ...(patch.recurrence !== undefined ? { recurrence: patch.recurrence || null } : {}),
        ...(patch.dueAt !== undefined && !nextDue
          ? { remindOffset: null, remindAt: null, recurrence: null }
          : {}),
        ...(patch.properties !== undefined
          ? { properties: mergePropertyPatch(t.properties, patch.properties) }
          : {}),
        ...(patch.assigneeId !== undefined ? predictedAssignee(t, patch.assigneeId ?? null, qc) : {}),
        ...movedTo(t, patch),
      };
    },
  );
}

export function useMoveTask() {
  return useTaskWrite(
    ({ idOrKey, move }: { idOrKey: string; move: TaskMove; predictedPosition?: number }, qc) =>
      apiOf(qc).tasks.move(idOrKey, move),
    (t, { move, predictedPosition }) => ({
      ...t,
      ...movedTo(t, move),
      ...(predictedPosition !== undefined ? { position: predictedPosition } : {}),
      ...(move.parentTaskId !== undefined ? { parentTaskId: move.parentTaskId ?? null } : {}),
    }),
  );
}

export function useMoveTaskToDay() {
  const { data: settings } = useSettings();
  const tz = safeTimezone(settings?.personal.timezone);
  return useTaskWrite(
    ({ idOrKey, day }: { idOrKey: string; day: string; motion?: MotionKind }, qc) =>
      apiOf(qc).tasks.moveToDay(idOrKey, day),
    (t, { day }) => ({ ...t, dueAt: composeDueAt(day, splitDue(t.dueAt, tz)?.time ?? "", tz) }),
  );
}

/**
 * Adds or removes labels with `addLabelIds` / `removeLabelIds`, so somebody else's concurrent
 * change to the same list is never overwritten. `optimisticLabels` is what the caches show at once.
 */
export function useUpdateLabels() {
  return useTaskWrite(
    (
      {
        idOrKey,
        patch,
      }: {
        idOrKey: string;
        patch: Pick<TaskPatch, "addLabelIds" | "removeLabelIds">;
        optimisticLabels?: Task["labels"];
      },
      qc,
    ) => apiOf(qc).tasks.update(idOrKey, patch),
    (t, { optimisticLabels }) => ({ ...t, labels: optimisticLabels ?? t.labels }),
  );
}

/**
 * Adds or removes dependencies with `addDependsOn` / `removeDependsOn`, so an agent's concurrent
 * change to the same list is never overwritten. `optimisticDependsOn` is what the caches show at once.
 */
export function useUpdateDependencies() {
  return useTaskWrite(
    (
      {
        idOrKey,
        patch,
      }: {
        idOrKey: string;
        patch: Pick<TaskPatch, "addDependsOn" | "removeDependsOn">;
        optimisticDependsOn?: Task["dependsOn"];
      },
      qc,
    ) => apiOf(qc).tasks.update(idOrKey, patch),
    (t, { optimisticDependsOn }) => {
      const dependsOn = optimisticDependsOn ?? t.dependsOn;
      return {
        ...t,
        dependsOn,
        openDependencies: dependsOn.filter((dep) => dep.status === "open").length,
      };
    },
  );
}

export function useReorderTasks() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: TaskReorderInput) => apiOf(qc).tasks.reorder(input),
    onMutate: async ({ ids, parentTaskId }) => {
      if (!parentTaskId) return {};
      const key = queryKeys.taskSubtasks(parentTaskId);
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Task[]>(key);
      if (!prev || prev.length !== ids.length) return {};
      const byId = new Map(prev.map((t) => [t.id, t]));
      // The server numbers the list the same way.
      const reordered = ids.flatMap((id, i) => {
        const task = byId.get(id);
        return task ? [{ ...task, position: (i + 1) * 1000 }] : [];
      });
      if (reordered.length !== prev.length) return {};
      expectReorder(ids);
      qc.setQueryData(key, reordered);
      return { key, prev };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.key) qc.setQueryData(ctx.key, ctx.prev);
    },
    onSettled: (_data, error, _vars, ctx) => {
      if (error || !ctx?.key) invalidateTaskViews(qc);
      else void qc.invalidateQueries({ queryKey: queryKeys.activity() });
    },
  });
}

export function useCompleteTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ idOrKey, opts }: { idOrKey: string; opts?: CompleteOptions }) =>
      apiOf(qc).tasks.complete(idOrKey, opts),
    onMutate: ({ idOrKey }) => {
      const write = beginTaskWrite(qc, idOrKey);
      noteMotion(write.key, "complete");
      predictStatus(qc, write, "done");
      return write;
    },
    onError: (error, _vars, write) => rollBackTaskWrite(qc, write, error),
    onSettled: (result, _error, _vars, write) => {
      // Completing a task settles its open questions.
      void qc.invalidateQueries({ predicate: ({ queryKey }) => queryKey[2] === "comments" });
      // Completed subtasks and a recurring task's next occurrence aren't in the answer in full.
      const simple = result?.completedIds.length === 1 && !result.spawned;
      if (result && !simple) {
        noteMotion(result.completedIds, "complete");
        if (result.spawned) noteMotion(result.spawned.id, "move");
      }
      endTaskWrite(qc, write, !(write && simple && commitCompleted(qc, write)));
    },
  });
}

export function useReopenTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ idOrKey, opts }: { idOrKey: string; opts?: TaskReopenInput }) =>
      apiOf(qc).tasks.reopen(idOrKey, opts),
    onMutate: ({ idOrKey }) => {
      const write = beginTaskWrite(qc, idOrKey);
      noteMotion(write.key, "move");
      predictStatus(qc, write, "open");
      return write;
    },
    onError: (error, _vars, write) => rollBackTaskWrite(qc, write, error),
    onSettled: (tasks, _error, { opts }, write) => {
      if (tasks && tasks.length > 1)
        noteMotion(
          tasks.map(({ id }) => id),
          "move",
        );
      const task = tasks?.length === 1 ? tasks[0] : undefined;
      // Undoing a recurring completion also takes back the next occurrence it made.
      const simple = task && write && !(opts?.undoCompletion && task.recurrence);
      const covered =
        simple &&
        commitTask(qc, task, write) &&
        (write.before?.status !== "done" || addProgress(qc, task.parentTaskId, { done: -1, total: 0 }));
      endTaskWrite(qc, write, !covered);
      if (opts?.undoCompletion) void qc.invalidateQueries({ queryKey: queryKeys.trash() });
    },
  });
}

export type DuplicateTaskVars = { idOrKey: string; idempotencyKey?: string };

export function useDuplicateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: string | DuplicateTaskVars) => {
      const idOrKey = typeof vars === "string" ? vars : vars.idOrKey;
      const idempotencyKey = typeof vars === "string" ? undefined : vars.idempotencyKey;
      return apiOf(qc).tasks.duplicate(idOrKey, { idempotencyKey });
    },
    // Copied subtasks aren't in the answer, and Home or the calendar may show them.
    onSuccess: ({ task, subtasks }) => endTaskWrite(qc, undefined, !commitNewTask(qc, task) || subtasks > 0),
    onError: () => invalidateTaskViews(qc),
  });
}

export function useDeleteTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (idOrKey: string) => apiOf(qc).tasks.delete(idOrKey),
    onMutate: (idOrKey) => {
      const write = beginTaskWrite(qc, idOrKey);
      noteMotion(write.key, "move");
      if (write.before) removeTask(qc, write.before, { predicted: true });
      return write;
    },
    onSuccess: (_data, idOrKey, write) => {
      const task = write.before;
      let covered = false;
      if (task) {
        dropDeletedTask(qc, task, { rowsRemoved: true });
        adjustBoardCounts(qc, task, null);
        const { done, total } = task.progress;
        const parentUpdated = addProgress(qc, task.parentTaskId, {
          done: -done - (task.status === "done" ? 1 : 0),
          total: -total - 1,
        });
        covered = parentUpdated && total === 0;
      }
      // The pane still shows the task for a moment; refetching it would only answer 404.
      void qc.invalidateQueries({
        predicate: ({ queryKey, state }) =>
          queryKey[0] === "task" &&
          (queryKey[1] === idOrKey || (task ? matchesTask(task, String(queryKey[1])) : false)) &&
          state.data !== undefined,
        refetchType: "none",
      });
      if (!covered) {
        void qc.invalidateQueries({
          predicate: ({ queryKey }) =>
            ["boards", "home", "calendar"].includes(String(queryKey[0])) || queryKey[2] === "cards",
        });
        if (task?.parentTaskId) void qc.invalidateQueries({ queryKey: queryKeys.task(task.parentTaskId) });
      }
      void qc.invalidateQueries({ queryKey: queryKeys.tasks() });
      void qc.invalidateQueries({ queryKey: queryKeys.trash() });
      endTaskWrite(qc, write, false);
    },
    onError: (error, _idOrKey, write) => {
      rollBackTaskWrite(qc, write, error);
      endTaskWrite(qc, write, true);
    },
  });
}

export function useRestoreTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (idOrKey: string) => apiOf(qc).tasks.restore(idOrKey),
    onSettled: (_result, _error, idOrKey) => {
      noteMotion(idOrKey, "move");
      invalidateTaskViews(qc);
      void qc.invalidateQueries({ queryKey: queryKeys.trash() });
      void qc.invalidateQueries({ queryKey: queryKeys.users, refetchType: "none" });
    },
  });
}
