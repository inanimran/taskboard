import {
  type QueryClient,
  type UseQueryResult,
  useMutation,
  useQueries,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  BoardCards,
  BoardStage,
  Label,
  MeResponse,
  NewTask,
  Task,
  UserListItem,
} from "@taskboard/client";
import { api } from "../client";
import { queryKeys } from "../keys";
import { randomId } from "../ownEvents";
import { labelsQuery } from "../queries";
import { removeTask, resolveBoardKeys } from "./taskCaches";
import { beginTaskWrite, commitNewTask, endTaskWrite, predictTask } from "./taskWrites";

const flattenLabels = (results: UseQueryResult<Label[]>[]): Label[] => results.flatMap((r) => r.data ?? []);

/**
 * Labels of every given board, from the same per-board caches the board page uses. That is a request
 * per board, so pass `enabled: false` until they are needed; loaded labels are returned either way.
 */
export function useLabelsOfBoards(boardIds: string[], { enabled = true } = {}): Label[] {
  return useQueries({
    queries: boardIds.map((id) => ({ ...labelsQuery(id), enabled })),
    combine: flattenLabels,
  });
}

export type QuickCreateVars = {
  input: NewTask & { boardId: string };
  idempotencyKey?: string;
  /** What the placeholder shows until the server answers. */
  board: { id: string; key: string; name: string };
  labels: Label[];
  tz: string;
};

type AssignmentFields = Pick<
  Task,
  "assigneeId" | "assignee" | "assignedAt" | "assignedBy" | "assignmentSeenAt"
>;

function placeholderTask(
  { input, board, labels }: QuickCreateVars,
  tempId: string,
  stageId: string | null,
  assignment: AssignmentFields,
): Task {
  const now = new Date().toISOString();
  const dueAt = input.dueAt ?? null;
  return {
    id: tempId,
    title: input.title ?? null,
    notes: null,
    number: 0,
    boardId: board.id,
    identifier: `${board.key}-…`,
    stageId,
    status: "open",
    priority: input.priority ?? "none",
    dueAt,
    dueHasTime: Boolean(dueAt?.includes("T")),
    remindOffset: null,
    remindAt: null,
    remindedAt: null,
    reminderSeenAt: null,
    recurrence: input.recurrence ?? null,
    recurrenceDay: null,
    recurrenceClock: null,
    parentTaskId: null,
    position: input.position ?? Number.MAX_SAFE_INTEGER,
    completedAt: null,
    ...assignment,
    createdBy: null,
    createdByUserId: null,
    nextTaskId: null,
    labels: labels
      .filter((l) => input.labelIds?.includes(l.id))
      .map((l) => ({ id: l.id, name: l.name, color: l.color })),
    dependsOn: [],
    requiredBy: [],
    openDependencies: 0,
    progress: { done: 0, total: 0 },
    createdAt: now,
    updatedAt: now,
  };
}

/** The board's first stage, from its loaded cards or else its stages. Null when neither is loaded. */
export function cachedFirstStageId(qc: QueryClient, boardId: string): string | null {
  const cards = resolveBoardKeys(qc, boardId)
    .flatMap((key) => qc.getQueriesData<BoardCards>({ queryKey: queryKeys.boardCards(key) }))
    .find(([, data]) => data)?.[1];
  const column = cards?.columns.find((col) => col.stageId !== null);
  return column?.stageId ?? qc.getQueryData<BoardStage[]>(queryKeys.stages(boardId))?.[0]?.id ?? null;
}

/**
 * Creates a task with every quick-add field in one request, showing it at once in the board columns
 * and Home lists. The placeholder is swapped for the real task on success and dropped on failure, so
 * chained quick adds never roll each other back.
 */
export function useQuickCreateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ input, idempotencyKey }: QuickCreateVars) => api.tasks.create(input, { idempotencyKey }),
    onMutate: (vars) => {
      const write = beginTaskWrite(qc, `optimistic-${randomId()}`);
      const { stageId } = vars.input;
      const assigneeId = vars.input.assigneeId ?? null;
      const users = qc.getQueryData<UserListItem[]>(queryKeys.users) ?? [];
      const listed = assigneeId ? users.find((user) => user.id === assigneeId) : undefined;
      const me = qc.getQueryData<MeResponse>(queryKeys.auth)?.user;
      const nowIso = new Date().toISOString();
      const assignment: AssignmentFields = assigneeId
        ? {
            assigneeId,
            assignee: {
              id: assigneeId,
              username: listed?.username ?? "…",
              disabled: listed?.disabled ?? false,
            },
            assignedAt: nowIso,
            assignedBy: me?.username ?? null,
            assignmentSeenAt: me?.id === assigneeId ? nowIso : null,
          }
        : {
            assigneeId: null,
            assignee: null,
            assignedAt: null,
            assignedBy: null,
            assignmentSeenAt: null,
          };
      // No stage means the board's first stage.
      const task = placeholderTask(
        vars,
        write.key,
        stageId ?? cachedFirstStageId(qc, vars.board.id),
        assignment,
      );
      predictTask(qc, write, task);
      return write;
    },
    onSettled: (created, _error, _vars, write) => {
      if (write?.predicted) removeTask(qc, write.predicted);
      endTaskWrite(qc, write, !(created && commitNewTask(qc, created)));
    },
  });
}
