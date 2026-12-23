import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BoardListQuery, BoardPatch, NewBoardInput, NewLabelInput } from "@taskboard/client";
import { invalidateBoardViews, useBoardLabels, useBoardStages } from "../board-hooks";
import { api } from "../client";
import { queryKeys } from "../keys";
import { boardQuery, boardsQuery } from "../queries";
import { resolveBoardKeys } from "./taskCaches";

export function useBoards(query?: BoardListQuery) {
  return useQuery(boardsQuery(query));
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
    onSuccess: (updated, { patch }) => {
      qc.setQueryData(queryKeys.board(updated.id), updated);
      // The key is part of every task's identifier and the name is shown on Home.
      if (patch.key !== undefined || patch.name !== undefined) invalidateBoardViews(qc);
      else void qc.invalidateQueries({ queryKey: queryKeys.boards() });
    },
    onError: () => invalidateBoardViews(qc),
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
