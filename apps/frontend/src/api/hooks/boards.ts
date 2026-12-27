import { arrayMove } from "@dnd-kit/sortable";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  Board,
  BoardListQuery,
  BoardListResult,
  BoardPatch,
  NewBoardInput,
  NewLabelInput,
} from "@taskboard/client";
import { useToast } from "../../ui";
import { invalidateBoardViews, useBoardLabels, useBoardStages } from "../board-hooks";
import { api, errorMessage, isApiError, recoverInterval } from "../client";
import { queryKeys } from "../keys";
import { boardQuery, boardsQuery } from "../queries";
import { resolveBoardKeys } from "./taskCaches";

export function useBoards(query?: BoardListQuery) {
  return useQuery(boardsQuery(query));
}

const onlyArchived = (boards: BoardListResult) => boards.filter((board) => board.archivedAt);

/** The archived boards, or undefined while they are not loaded. */
export function useArchivedBoards({ enabled = true } = {}): BoardListResult | undefined {
  return useQuery({
    ...boardsQuery({ includeArchived: true }),
    enabled,
    refetchInterval: recoverInterval,
    select: onlyArchived,
  }).data;
}

export function useBoard(id: string) {
  const qc = useQueryClient();
  return useQuery({ ...boardQuery(qc, id), enabled: Boolean(id) });
}

export function useStages(boardId: string | undefined) {
  return useBoardStages(boardId ?? "");
}

export function useLabels(boardId: string | undefined) {
  return useBoardLabels(boardId ?? "");
}

export function useCreateLabel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ boardId, input }: { boardId: string; input: NewLabelInput }) =>
      api.labels.create(boardId, input),
    // A new label isn't on any task yet, so only the board's list of labels changes. Also after an error:
    // the label may exist with only the answer lost, and this tab ignores events about its own changes.
    onSettled: (_label, _error, { boardId }) => {
      for (const key of resolveBoardKeys(qc, boardId)) {
        void qc.invalidateQueries({ queryKey: queryKeys.labels(key) });
      }
    },
  });
}

export function useCreateBoard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ idempotencyKey, ...input }: NewBoardInput & { idempotencyKey?: string }) =>
      api.boards.create(input, { idempotencyKey }),
    onSuccess: (created) => {
      qc.setQueryData(queryKeys.board(created.id), created);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: queryKeys.boards() }),
  });
}

export function useUpdateBoard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: BoardPatch }) => api.boards.update(id, patch),
    onMutate: async ({ id, patch }) => {
      const starred = patch.starred;
      if (starred === undefined) return;
      await qc.cancelQueries({ queryKey: queryKeys.boards() });
      const previous = qc.getQueryData<BoardListResult>(queryKeys.boards());
      qc.setQueryData<BoardListResult>(queryKeys.boards(), (prev) =>
        optimisticSetBoardStar(prev, id, starred),
      );
      const previousBoard = qc.getQueryData<Board>(queryKeys.board(id));
      if (previousBoard) {
        qc.setQueryData<Board>(queryKeys.board(id), { ...previousBoard, starred });
      }
      return { previous, previousBoard };
    },
    onSuccess: (updated, { patch }) => {
      qc.setQueryData(queryKeys.board(updated.id), updated);
      // The key is part of every task's identifier and the name is shown on Home.
      if (patch.key !== undefined || patch.name !== undefined) invalidateBoardViews(qc);
      else void qc.invalidateQueries({ queryKey: queryKeys.boards() });
    },
    onError: (_err, { id }, ctx) => {
      if (ctx?.previous !== undefined) qc.setQueryData(queryKeys.boards(), ctx.previous);
      if (ctx?.previousBoard !== undefined) qc.setQueryData(queryKeys.board(id), ctx.previousBoard);
      invalidateBoardViews(qc);
    },
  });
}

/** The full visible board id order after a drop, or null when the drop is ignored. */
export function reorderBoardIds(
  boards: BoardListResult,
  activeId: string,
  overId: string | null,
): string[] | null {
  if (!overId || activeId === overId) return null;
  const ids = boards.map((board) => board.id);
  const from = ids.indexOf(activeId);
  const to = ids.indexOf(overId);
  if (from < 0 || to < 0) return null;
  return arrayMove(ids, from, to);
}

/** The cached board list in the requested order, or unchanged when there is none. */
export function optimisticReorderBoards(
  boards: BoardListResult | undefined,
  ids: string[],
): BoardListResult | undefined {
  if (!boards) return boards;
  const order = new Map(ids.map((id, index) => [id, index]));
  return [...boards].sort((a, b) => (order.get(a.id) ?? ids.length) - (order.get(b.id) ?? ids.length));
}

/** Sets a board's star and, when newly starring, moves it after the last starred board. */
export function optimisticSetBoardStar(
  boards: BoardListResult | undefined,
  id: string,
  starred: boolean,
): BoardListResult | undefined {
  if (!boards) return boards;
  const current = boards.find((board) => board.id === id);
  if (!current || current.starred === starred) return boards;
  const next = boards.map((board) => (board.id === id ? { ...board, starred } : board));
  if (!starred || current.archivedAt) return next;
  const moved = next.find((board) => board.id === id);
  if (!moved) return next;
  const others = next.filter((board) => board.id !== id);
  const lastStarred = others.findLastIndex((board) => board.starred);
  others.splice(lastStarred + 1, 0, moved);
  return others;
}

export function useReorderBoards() {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: (ids: string[]) => api.boards.reorder(ids),
    onMutate: async (ids) => {
      await qc.cancelQueries({ queryKey: queryKeys.boards() });
      const previous = qc.getQueryData<BoardListResult>(queryKeys.boards());
      qc.setQueryData<BoardListResult>(queryKeys.boards(), (prev) => optimisticReorderBoards(prev, ids));
      return { previous };
    },
    onError: (err, _ids, ctx) => {
      if (ctx?.previous !== undefined) qc.setQueryData(queryKeys.boards(), ctx.previous);
      toast({
        title: "Could not reorder boards",
        description:
          isApiError(err) && err.code === "invalid"
            ? "The board list changed. Try again."
            : errorMessage(err, "Failed to reorder boards."),
        variant: "danger",
        group: {
          key: "failed:board",
          title: (count) => `Could not update ${count} boards`,
        },
      });
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: queryKeys.boards() }),
  });
}

export function useUnarchiveBoard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.boards.unarchive(id),
    onSuccess: (updated) => {
      qc.setQueryData(queryKeys.board(updated.id), updated);
    },
    onSettled: () => invalidateBoardViews(qc),
  });
}
