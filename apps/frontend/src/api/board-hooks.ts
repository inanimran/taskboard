import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  Board,
  BoardCards,
  BoardCardsQuery,
  BoardListResult,
  LabelPatch,
  NewLabelInput,
  NewStageInput,
  Settings,
  StagePatch,
  Task,
  TaskBulkInput,
  TaskMove,
} from "@taskboard/client";
import { useCallback } from "react";
import { noteMotion } from "../lib/motion";
import { recoverInterval } from "./client";
import { resolveBoardKeys } from "./hooks/taskCaches";
import {
  beginTaskWrite,
  commitTask,
  endTaskWrite,
  rollBackTaskWrite,
  type TaskWrite,
} from "./hooks/taskWrites";
import { queryKeys } from "./keys";
import { cardsQuery, labelsQuery, stagesQuery } from "./queries";
import { apiOf } from "./scope";

/** Everything a board edit can make stale: the board's own caches plus the cross-board views. */
export function invalidateBoardViews(qc: QueryClient, boardId?: string) {
  const boards = boardId ? resolveBoardKeys(qc, boardId).map(queryKeys.board) : [["board"]];
  for (const queryKey of boards) void qc.invalidateQueries({ queryKey });
  for (const root of ["boards", "tasks", "home", "calendar", "activity"]) {
    void qc.invalidateQueries({ queryKey: [root] });
  }
  void qc.invalidateQueries({
    predicate: ({ queryKey }) => queryKey[0] === "task" && queryKey[2] !== "comments",
  });
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/**
 * Card columns for the board page, filtered on the server by `query`. Changing the filters keeps the
 * previous columns on screen until the new ones arrive.
 */
export function useBoardCardsView(boardId: string, query: BoardCardsQuery, { enabled = true } = {}) {
  const options = cardsQuery(boardId, query);
  const result = useQuery({
    ...options,
    enabled: enabled && Boolean(boardId),
    refetchInterval: recoverInterval,
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === boardId ? previous : undefined,
  });
  return { ...result, queryKey: options.queryKey };
}

export function useBoardStages(boardId: string) {
  return useQuery({ ...stagesQuery(boardId), enabled: Boolean(boardId) });
}

export function useBoardLabels(boardId: string) {
  return useQuery({ ...labelsQuery(boardId), enabled: Boolean(boardId) });
}

// ---------------------------------------------------------------------------
// Board actions
// ---------------------------------------------------------------------------

export type BoardAction = "archive" | "unarchive" | "setDefault" | "delete" | "restore";

export function boardActionInvalidation(action: BoardAction): {
  taskViews: boolean;
  settings: boolean;
  boards: boolean;
  boardDetails: boolean;
  trash: boolean;
} {
  if (action === "setDefault") {
    return { taskViews: false, settings: true, boards: true, boardDetails: true, trash: false };
  }
  return { taskViews: true, settings: true, boards: false, boardDetails: false, trash: true };
}

export function useBoardAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, action }: { id: string; action: BoardAction }) => {
      if (action === "archive") await apiOf(qc).boards.archive(id);
      else if (action === "unarchive") await apiOf(qc).boards.unarchive(id);
      else if (action === "setDefault") await apiOf(qc).boards.setDefault(id);
      else if (action === "delete") await apiOf(qc).boards.delete(id);
      else await apiOf(qc).boards.restore(id);
    },
    onMutate: async ({ id, action }) => {
      if (action !== "setDefault") return;
      await qc.cancelQueries({ queryKey: queryKeys.boards() });
      const previous = qc.getQueryData<BoardListResult>(queryKeys.boards());
      qc.setQueryData<BoardListResult>(queryKeys.boards(), (boards) =>
        boards?.map((board) =>
          board.id === id ? { ...board, isDefault: true } : { ...board, isDefault: false },
        ),
      );
      const previousBoards: Array<[readonly unknown[], Board]> = [];
      for (const [key, board] of qc.getQueriesData<Board>({ queryKey: ["board"] })) {
        if (key.length !== 2 || !board) continue;
        previousBoards.push([key, board]);
        qc.setQueryData<Board>(key, { ...board, isDefault: board.id === id });
      }
      await qc.cancelQueries({ queryKey: queryKeys.settings });
      const previousSettings = qc.getQueryData<Settings>(queryKeys.settings);
      if (previousSettings) {
        qc.setQueryData<Settings>(queryKeys.settings, {
          ...previousSettings,
          personal: { ...previousSettings.personal, defaultBoardId: id },
        });
      }
      return { previous, previousBoards, previousSettings };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous !== undefined) qc.setQueryData(queryKeys.boards(), ctx.previous);
      for (const [key, board] of ctx?.previousBoards ?? []) qc.setQueryData(key, board);
      if (ctx?.previousSettings !== undefined) {
        qc.setQueryData(queryKeys.settings, ctx.previousSettings);
      }
    },
    onSettled: (_data, err, { id, action }) => {
      if (action === "delete" && !err) {
        // The board page is leaving; refetching the deleted board's own queries would only 404.
        void qc.invalidateQueries({ queryKey: queryKeys.boards() });
        void qc.invalidateQueries({ queryKey: queryKeys.settings });
        void qc.invalidateQueries({ queryKey: queryKeys.tasks() });
        void qc.invalidateQueries({ queryKey: queryKeys.home() });
        void qc.invalidateQueries({ queryKey: queryKeys.calendar() });
        void qc.invalidateQueries({ queryKey: ["task"] });
        void qc.invalidateQueries({ queryKey: queryKeys.board(id), refetchType: "none" });
      } else {
        const effect = boardActionInvalidation(action);
        if (effect.taskViews) invalidateBoardViews(qc, id);
        if (effect.boards) void qc.invalidateQueries({ queryKey: queryKeys.boards() });
        if (effect.boardDetails) {
          void qc.invalidateQueries({
            predicate: ({ queryKey }) => queryKey[0] === "board" && queryKey.length === 2,
          });
        }
        if (effect.settings) void qc.invalidateQueries({ queryKey: queryKeys.settings });
      }
      const effect = boardActionInvalidation(action);
      if (effect.trash) void qc.invalidateQueries({ queryKey: queryKeys.trash() });
    },
  });
}

// ---------------------------------------------------------------------------
// Tasks on a board
// ---------------------------------------------------------------------------

export type MoveCardVars = {
  boardId: string;
  idOrKey: string;
  move: TaskMove;
  /** The board state to show until the server answers, written to `queryKey` before the request. */
  optimistic?: { queryKey: readonly unknown[]; data: BoardCards };
  /** Called with the saved task, even when another move follows before this one answers. */
  onSuccess?: (task: Task) => void;
};

type MoveCardCallbacks = { onError?: (error: unknown) => void };

/**
 * Moves a card within or across boards. The optimistic write happens synchronously in `move`: a
 * render between the drop and the write would show the card back where it came from.
 */
export function useMoveCard() {
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: ({ idOrKey, move }: MoveCardVars & { write: TaskWrite }) =>
      apiOf(qc).tasks.move(idOrKey, move),
    onSuccess: (task, { onSuccess }) => onSuccess?.(task),
    onError: (error, { write }) => rollBackTaskWrite(qc, write, error),
    onSettled: (task, _error, { write }) => endTaskWrite(qc, write, !(task && commitTask(qc, task, write))),
  });
  const { mutate } = mutation;

  const move = useCallback(
    (vars: MoveCardVars, callbacks: MoveCardCallbacks = {}) => {
      const write = beginTaskWrite(qc, vars.idOrKey);
      if (vars.optimistic) qc.setQueryData(vars.optimistic.queryKey, vars.optimistic.data);
      mutate({ ...vars, write }, { onError: callbacks.onError });
    },
    [qc, mutate],
  );

  return { move, isPending: mutation.isPending };
}

export function useBulkTasks() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: TaskBulkInput) => apiOf(qc).tasks.bulk(input),
    onSettled: (_result, _error, { ids, complete }) => {
      noteMotion(ids, complete ? "complete" : "move");
      invalidateBoardViews(qc);
      void qc.invalidateQueries({ queryKey: queryKeys.trash() });
      void qc.invalidateQueries({ queryKey: queryKeys.users, refetchType: "none" });
    },
  });
}

// ---------------------------------------------------------------------------
// Stages
// ---------------------------------------------------------------------------

export type CreateStageVars = NewStageInput & { boardId?: string; idempotencyKey?: string };

export function useCreateStage(boardId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ boardId: targetBoardId, idempotencyKey, ...input }: CreateStageVars) =>
      apiOf(qc).stages.create(targetBoardId ?? boardId, input, { idempotencyKey }),
    onSettled: (_data, _error, vars) => invalidateBoardViews(qc, vars?.boardId ?? boardId),
  });
}

export function useUpdateStage(boardId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: StagePatch }) => apiOf(qc).stages.update(id, patch),
    onMutate: async ({ id, patch }) => {
      await qc.cancelQueries({ queryKey: queryKeys.boardCards(boardId) });
      const previous = qc.getQueriesData<BoardCards>({ queryKey: queryKeys.boardCards(boardId) });
      qc.setQueriesData<BoardCards>({ queryKey: queryKeys.boardCards(boardId) }, (prev) =>
        prev
          ? {
              ...prev,
              columns: prev.columns.map((col) =>
                col.stageId === id
                  ? {
                      ...col,
                      ...(patch.name !== undefined && patch.name !== null ? { name: patch.name } : {}),
                      ...(patch.color !== undefined ? { color: patch.color } : {}),
                    }
                  : col,
              ),
            }
          : prev,
      );
      return { previous };
    },
    onError: (_err, _vars, ctx) => {
      for (const [key, data] of ctx?.previous ?? []) qc.setQueryData(key, data);
    },
    onSettled: () => invalidateBoardViews(qc, boardId),
  });
}

export function useDeleteStage(boardId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, moveTo }: { id: string; moveTo?: string | null }) =>
      apiOf(qc).stages.delete(id, moveTo ? { moveTo } : {}),
    onSettled: () => invalidateBoardViews(qc, boardId),
  });
}

export function useReorderStages(boardId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => apiOf(qc).stages.reorder(boardId, ids),
    onMutate: async (ids) => {
      await qc.cancelQueries({ queryKey: queryKeys.boardCards(boardId) });
      const previous = qc.getQueriesData<BoardCards>({ queryKey: queryKeys.boardCards(boardId) });
      const order = new Map(ids.map((id, index) => [id, index]));
      qc.setQueriesData<BoardCards>({ queryKey: queryKeys.boardCards(boardId) }, (prev) =>
        prev
          ? {
              ...prev,
              columns: [...prev.columns].sort(
                (a, b) =>
                  (a.stageId === null ? ids.length : (order.get(a.stageId) ?? ids.length)) -
                  (b.stageId === null ? ids.length : (order.get(b.stageId) ?? ids.length)),
              ),
            }
          : prev,
      );
      return { previous };
    },
    onError: (_err, _vars, ctx) => {
      for (const [key, data] of ctx?.previous ?? []) qc.setQueryData(key, data);
    },
    onSettled: () => invalidateBoardViews(qc, boardId),
  });
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export function useCreateBoardLabel(boardId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: NewLabelInput) => apiOf(qc).labels.create(boardId, input),
    onSettled: () => invalidateBoardViews(qc, boardId),
  });
}

export function useUpdateLabel(boardId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: LabelPatch }) => apiOf(qc).labels.update(id, patch),
    onSettled: () => invalidateBoardViews(qc, boardId),
  });
}

export function useDeleteLabel(boardId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiOf(qc).labels.delete(id),
    onSettled: () => invalidateBoardViews(qc, boardId),
  });
}
