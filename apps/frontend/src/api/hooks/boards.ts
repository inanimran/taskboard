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
import { errorMessage, isApiError, recoverInterval } from "../client";
import { queryKeys } from "../keys";
import { boardQuery, boardsQuery } from "../queries";
import { apiOf } from "../scope";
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
      apiOf(qc).labels.create(boardId, input),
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
      apiOf(qc).boards.create(input, { idempotencyKey }),
    onSuccess: (created) => {
      qc.setQueryData(queryKeys.board(created.id), created);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.boards() });
      void qc.invalidateQueries({ queryKey: queryKeys.settings });
    },
  });
}

export function useUpdateBoard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: BoardPatch }) => apiOf(qc).boards.update(id, patch),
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
    onError: (_err, { id, patch }, ctx) => {
      if (ctx?.previous !== undefined) qc.setQueryData(queryKeys.boards(), ctx.previous);
      if (ctx?.previousBoard !== undefined) qc.setQueryData(queryKeys.board(id), ctx.previousBoard);
      if (patch.starred !== undefined) void qc.invalidateQueries({ queryKey: queryKeys.boards() });
      else invalidateBoardViews(qc);
    },
  });
}

function sharedBoardOrder(a: BoardListResult[number], b: BoardListResult[number]): number {
  return (
    (a.position ?? 0) - (b.position ?? 0) ||
    (a.createdAt ?? "").localeCompare(b.createdAt ?? "") ||
    a.id.localeCompare(b.id)
  );
}

/**
 * The new shared order after a drop, or null when the drop is ignored. Only the dragged board moves
 * in the shared order, beside its target; starred and unstarred boards are separate groups.
 */
export function reorderBoardIds(
  boards: BoardListResult,
  activeId: string,
  overId: string | null,
): string[] | null {
  if (!overId || activeId === overId) return null;
  const active = boards.find((board) => board.id === activeId);
  const over = boards.find((board) => board.id === overId);
  if (!active || !over) return null;
  if (Boolean(active.starred) !== Boolean(over.starred)) return null;
  const visible = orderBoardsForCaller(boards);
  const fromVisible = visible.findIndex((board) => board.id === activeId);
  const toVisible = visible.findIndex((board) => board.id === overId);
  if (fromVisible < 0 || toVisible < 0) return null;
  const shared = [...boards].sort(sharedBoardOrder);
  const fromShared = shared.findIndex((board) => board.id === activeId);
  if (fromShared < 0) return null;
  const [moved] = shared.splice(fromShared, 1);
  if (!moved) return null;
  const toShared = shared.findIndex((board) => board.id === overId);
  if (toShared < 0) return null;
  shared.splice(fromVisible < toVisible ? toShared + 1 : toShared, 0, moved);
  return shared.map((board) => board.id);
}

/** The caller's board order: starred boards first, each group in the shared order. */
export function orderBoardsForCaller(boards: BoardListResult): BoardListResult {
  return [...boards].sort((a, b) => Number(b.starred) - Number(a.starred) || sharedBoardOrder(a, b));
}

/** The cached board list in the requested order, with starred boards still shown first. */
export function optimisticReorderBoards(
  boards: BoardListResult | undefined,
  ids: string[],
): BoardListResult | undefined {
  if (!boards) return boards;
  const order = new Map(ids.map((id, index) => [id, (index + 1) * 1000]));
  const reordered = boards.map((board) => {
    const position = order.get(board.id);
    return position === undefined ? board : { ...board, position };
  });
  return orderBoardsForCaller(reordered);
}

/** Sets a board's star and moves it into its group in the shared order; others keep their places. */
export function optimisticSetBoardStar(
  boards: BoardListResult | undefined,
  id: string,
  starred: boolean,
): BoardListResult | undefined {
  if (!boards) return boards;
  const current = boards.find((board) => board.id === id);
  if (!current || current.starred === starred) return boards;
  const next = boards.map((board) => (board.id === id ? { ...board, starred } : board));
  return orderBoardsForCaller(next);
}

export function useReorderBoards() {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: (ids: string[]) => apiOf(qc).boards.reorder(ids),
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
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.boards() });
      void qc.invalidateQueries({ queryKey: queryKeys.settings });
    },
  });
}

export function useUnarchiveBoard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiOf(qc).boards.unarchive(id),
    onSuccess: (updated) => {
      qc.setQueryData(queryKeys.board(updated.id), updated);
    },
    onSettled: () => {
      invalidateBoardViews(qc);
      void qc.invalidateQueries({ queryKey: queryKeys.settings });
    },
  });
}
