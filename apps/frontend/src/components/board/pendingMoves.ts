import { useQueryClient } from "@tanstack/react-query";
import type { BoardCards, TaskMove } from "@taskboard/client";
import { useCallback, useMemo, useState } from "react";

/** A card dropped into a stage, placed next to one neighbour; without one it goes to the end. */
export type CardMove = {
  taskId: string;
  stageId: string;
  afterId: string | null;
  beforeId: string | null;
};

type HeldMove = CardMove & { request: TaskMove; settled: boolean };

/** How long a saved move may disagree with the server's cards before the server's version wins. */
const RECONCILE_MS = 2000;

/** Applies a move to the cards. Returns the same object when they already show it. */
export function applyMove(cards: BoardCards, move: CardMove): BoardCards {
  const { taskId, stageId, afterId, beforeId } = move;
  const task = cards.columns.flatMap((col) => col.tasks).find((t) => t.id === taskId);
  const target = cards.columns.find((col) => col.stageId === stageId);
  if (!task || !target) return cards;

  const anchorId = afterId ?? beforeId;
  const others = target.tasks.filter((t) => t.id !== taskId);
  const anchor = anchorId ? others.findIndex((t) => t.id === anchorId) : -1;
  const current = target.tasks.indexOf(task);
  if (current >= 0 && anchor < 0) return cards;
  const index = anchor < 0 ? others.length : afterId ? anchor + 1 : anchor;
  if (index === current) return cards;

  return {
    ...cards,
    columns: cards.columns.map((col) => {
      if (col === target) {
        const tasks = [...others.slice(0, index), { ...task, stageId }, ...others.slice(index)];
        return { ...col, tasks, count: col.count + (current < 0 ? 1 : 0) };
      }
      if (!col.tasks.includes(task)) return col;
      return { ...col, tasks: col.tasks.filter((t) => t !== task), count: col.count - 1 };
    }),
  };
}

/** Points a move at the card's neighbour in `cards`, where a later drop may have separated the two. */
function reanchor<T extends CardMove>(move: T, cards: BoardCards): T {
  const tasks = cards.columns.find((col) => col.stageId === move.stageId)?.tasks ?? [];
  const index = tasks.findIndex((t) => t.id === move.taskId);
  if (index < 0) return move;
  const afterId = tasks[index - 1]?.id ?? null;
  return { ...move, afterId, beforeId: afterId ? null : (tasks[index + 1]?.id ?? null) };
}

/**
 * Keeps dropped cards where they were dropped until the server's cards agree. The query cache alone
 * can't do that: it tells the board about a write some frames after the drop has rendered, and a
 * refetch that lands while the move is still being saved brings the old column back.
 */
export function usePendingMoves(serverCards: BoardCards) {
  const qc = useQueryClient();
  const [held, setHeld] = useState<HeldMove[]>([]);
  const cards = useMemo(() => held.reduce(applyMove, serverCards), [held, serverCards]);

  // Adjusting state while rendering: a saved move the server's cards already show has done its job.
  const open = held.filter((move) => !move.settled || applyMove(serverCards, move) !== serverCards);
  if (open.length < held.length) setHeld(open);

  /**
   * Shows `move` until the mutation that sends `request` (the same object) has settled. A failed move is let go
   * at once, so the card returns. `next` is the board as dropped.
   */
  const hold = useCallback(
    (move: CardMove, next: BoardCards, request: TaskMove, onError: (error: unknown) => void) => {
      const isThis = (m: HeldMove) => m.request === request;
      setHeld((prev) => [
        ...prev.filter((m) => m.taskId !== move.taskId).map((m) => reanchor(m, next)),
        { ...reanchor(move, next), request, settled: false },
      ]);

      // Followed through the mutation cache: callbacks given to `mutate` are dropped when a second
      // card is moved before the first one is saved.
      const cache = qc.getMutationCache();
      const mutation = cache.find({
        predicate: (m) => (m.state.variables as { move?: TaskMove } | undefined)?.move === request,
      });
      const release = () => setHeld((prev) => prev.filter((m) => !isThis(m)));
      if (!mutation) {
        release();
        onError(new Error("The move was not saved."));
        return;
      }
      const stop = cache.subscribe((event) => {
        if (event.mutation !== mutation) return;
        const { status, error } = mutation.state;
        if (status === "error") {
          stop();
          release();
          onError(error);
        } else if (status === "success") {
          stop();
          setHeld((prev) => prev.map((m) => (isThis(m) ? { ...m, settled: true } : m)));
          window.setTimeout(release, RECONCILE_MS);
        }
      });
    },
    [qc],
  );

  return { cards, hold };
}
