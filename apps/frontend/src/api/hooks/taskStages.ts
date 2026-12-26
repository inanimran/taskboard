import { type UseQueryResult, useQueries } from "@tanstack/react-query";
import type { BoardStage } from "@taskboard/client";
import { useMemo } from "react";
import type { TaskStage } from "../../components/StageIcon";
import { stagesQuery } from "../queries";
import { useBoards } from "./boards";

type BoardStages = { byId: Record<string, TaskStage>; loading: boolean };

/** What a circle needs to know about each stage of a board, by the stage's id. */
export function taskStagesOf(stages: readonly BoardStage[]): Record<string, TaskStage> {
  return Object.fromEntries(
    stages.map(({ id, color, name }, index) => [id, { index, count: stages.length, color, name }]),
  );
}

// Plain objects from a function that never changes: `useQueries` then keeps every stage that is still the
// same as the same object, so memoized rows don't render again.
export const combineStages = (results: UseQueryResult<BoardStage[]>[]): BoardStages[] =>
  results.map(({ data, isError }) => ({ byId: taskStagesOf(data ?? []), loading: !data && !isError }));

/** The stage of any task, for pages that show several boards. */
export function useTaskStages() {
  const { data: boards, isPending } = useBoards();
  const lists = useQueries({
    queries: (boards ?? []).map((board) => stagesQuery(board.id)),
    combine: combineStages,
  });
  return useMemo(() => {
    const byBoard = new Map(boards?.map((board, index) => [board.id, lists[index]]));
    return {
      /** Null for subtasks and unstaged tasks, and while the stages are not there. */
      stageFor: (boardId: string, stageId: string | null): TaskStage | null =>
        (stageId && byBoard.get(boardId)?.byId[stageId]) || null,
      /** The task has a stage, but its board's stages have not arrived yet. False once loading failed. */
      isStageLoading: (boardId: string, stageId: string | null): boolean =>
        stageId !== null && (isPending || Boolean(byBoard.get(boardId)?.loading)),
    };
  }, [boards, isPending, lists]);
}
