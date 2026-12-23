import type { DragEndEvent, DragOverEvent, DragStartEvent } from "@dnd-kit/core";
import { arrayMove } from "@dnd-kit/sortable";
import type { BoardCards, TaskMove } from "@taskboard/client";
import { type RefObject, startTransition, useCallback, useEffect, useRef, useState } from "react";
import { useMoveCard, useReorderStages } from "../../api/board-hooks";
import { errorMessage } from "../../api/client";
import { useToast } from "../../ui";
import type { CardFilter } from "./filters";
import type { KanbanSnapshot } from "./kanbanDnd";
import {
  columnKeyFromId,
  columnKeyOf,
  findContainer,
  isColumnId,
  type Lists,
  taskIdFromId,
  UNSTAGED_KEY,
} from "./kanbanIds";
import { applyMove, type usePendingMoves } from "./pendingMoves";

export type KanbanDragInput = {
  boardId: string;
  /** The cards on screen, with moves that are still being saved applied. */
  cards: BoardCards;
  /** The exact cache key the cards were read from, for the optimistic write. */
  cardsQueryKey: readonly unknown[];
  cardFilter: CardFilter | null;
  /** Keeps a dropped card in place until the server has caught up; must be stable. */
  hold: ReturnType<typeof usePendingMoves>["hold"];
  /** Visible card ids per column when nothing is being dragged. */
  baseLists: Lists;
};

/**
 * The neighbour to place a dropped card next to: the nearest one above it, else the one below. `list`
 * is the column as it was during the drag, so it can still name cards that were moved away or deleted
 * meanwhile; the server refuses those, and only cards `isNeighbour` accepts count.
 */
export function dropNeighbour(
  list: string[],
  taskId: string,
  isNeighbour: (id: string) => boolean,
): { afterId: string | null; beforeId: string | null } {
  const peers = list.filter((id) => id === taskId || isNeighbour(id));
  const at = peers.indexOf(taskId);
  const afterId = peers[at - 1] ?? null;
  return { afterId, beforeId: afterId ? null : (peers[at + 1] ?? null) };
}

/**
 * Drag state of the board: which card or column is lifted, and the column lists while a card is
 * carried between columns. Handlers are stable; they read the latest props and lists through refs.
 */
export function useKanbanDrag(input: KanbanDragInput, snapshot: RefObject<KanbanSnapshot>) {
  const { toast } = useToast();
  const moveCard = useMoveCard();
  const reorderStages = useReorderStages(input.boardId);

  const [dragLists, setDragLists] = useState<Lists | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [activeColumnKey, setActiveColumnKey] = useState<string | null>(null);

  const latest = useRef(input);
  latest.current = input;
  const actions = useRef({ move: moveCard.move, reorder: reorderStages.mutate, toast });
  actions.current = { move: moveCard.move, reorder: reorderStages.mutate, toast };
  const dragListsRef = useRef<Lists | null>(null);
  /** What the lifted card or column is over now; the event of a quick drop can still hold the last one. */
  const overRef = useRef<DragOverEvent["over"]>(null);
  const originRef = useRef<{ key: string; index: number } | null>(null);
  const lastDragEndRef = useRef(0);

  const setLists = useCallback((next: Lists | null) => {
    dragListsRef.current = next;
    setDragLists(next);
  }, []);

  const reset = useCallback(() => {
    setLists(null);
    setActiveTaskId(null);
    setActiveColumnKey(null);
    originRef.current = null;
    lastDragEndRef.current = Date.now();
  }, [setLists]);

  const onDragStart = useCallback(
    ({ active }: DragStartEvent) => {
      overRef.current = null;
      if (active.data.current?.type === "column") {
        setActiveColumnKey(columnKeyFromId(active.id));
        return;
      }
      const { baseLists } = latest.current;
      const taskId = taskIdFromId(active.id);
      const key = findContainer(active.id, baseLists);
      setActiveTaskId(taskId);
      setLists(baseLists);
      originRef.current = key ? { key, index: baseLists[key]?.indexOf(taskId) ?? -1 } : null;
    },
    [setLists],
  );

  // Only a move into another column changes state; reordering inside one is sortable transforms.
  const onDragOver = useCallback(
    ({ active, over }: DragOverEvent) => {
      overRef.current = over;
      const prev = dragListsRef.current;
      if (active.data.current?.type !== "card" || !over || !prev) return;
      const from = findContainer(active.id, prev);
      const to = findContainer(over.id, prev);
      if (!from || !to || from === to || to === UNSTAGED_KEY) return;
      const activeTaskId = taskIdFromId(active.id);
      const toItems = (prev[to] ?? []).filter((id) => id !== activeTaskId);
      let index = toItems.length;
      if (!isColumnId(over.id)) {
        const overIndex = toItems.indexOf(taskIdFromId(over.id));
        const translated = active.rect.current.translated;
        const below = translated ? translated.top > over.rect.top + over.rect.height / 2 : false;
        if (overIndex >= 0) index = overIndex + (below ? 1 : 0);
      }
      toItems.splice(index, 0, activeTaskId);
      // Untouched columns keep their arrays, so their memoized lists don't re-render.
      setLists({ ...prev, [from]: (prev[from] ?? []).filter((id) => id !== activeTaskId), [to]: toItems });
    },
    [setLists],
  );

  const finishColumnDrag = (active: DragEndEvent["active"], over: DragEndEvent["over"]) => {
    if (!over || over.id === active.id || !isColumnId(over.id)) return;
    const ids = snapshot.current.columns.flatMap((c) => (c.stageId ? [c.stageId] : []));
    const from = ids.indexOf(columnKeyFromId(active.id));
    const to = ids.indexOf(columnKeyFromId(over.id));
    if (from < 0 || to < 0 || from === to) return;
    actions.current.reorder(arrayMove(ids, from, to), {
      onError: (error) =>
        actions.current.toast({
          title: "Could not reorder stages",
          description: errorMessage(error),
          variant: "danger",
          group: {
            key: "failed:stage",
            title: (count) => `Could not update ${count} stages`,
          },
        }),
    });
  };

  const finishCardDrag = (active: DragEndEvent["active"], over: DragEndEvent["over"]) => {
    const current = dragListsRef.current;
    const origin = originRef.current;
    if (!over || !current || !origin) return;
    const activeTaskId = taskIdFromId(active.id);
    const key = findContainer(active.id, current);
    if (!key || key === UNSTAGED_KEY) return;
    let list = current[key] ?? [];
    if (!isColumnId(over.id) && over.id !== active.id && findContainer(over.id, current) === key) {
      list = arrayMove(list, list.indexOf(activeTaskId), list.indexOf(taskIdFromId(over.id)));
    }
    const index = list.indexOf(activeTaskId);
    if (index < 0 || (key === origin.key && index === origin.index)) return;
    place(activeTaskId, key, list);
  };

  /** Puts a card where `list`, the cards of column `key` as they should be, has it. */
  const place = (activeTaskId: string, key: string, list: string[]) => {
    const { boardId, cards, cardsQueryKey, cardFilter, hold } = latest.current;
    const task = snapshot.current.taskById.get(activeTaskId);
    const column = cards.columns.find((col) => columnKeyOf(col.stageId) === key);
    const stageId = column?.stageId;
    if (!task || !stageId) return false;
    // Place relative to a visible neighbour; the server slots it next to that task even when filters
    // hide others in between. Notes-only matches are listed last, out of board order, so they only
    // count as neighbours of each other.
    const matchOf = (id: string) => {
      const other = snapshot.current.taskById.get(id);
      return other && cardFilter ? cardFilter(other) : "direct";
    };
    const match = matchOf(task.id);
    const inStage = new Set(column.tasks.map((t) => t.id));
    const { afterId, beforeId } = dropNeighbour(
      list,
      task.id,
      (id) => inStage.has(id) && matchOf(id) === match,
    );

    const move = { taskId: task.id, stageId, afterId, beforeId };
    const next = applyMove(cards, move);
    if (next === cards) return false;
    const request: TaskMove = { stageId, ...(afterId ? { afterId } : beforeId ? { beforeId } : {}) };
    actions.current.move({
      boardId,
      idOrKey: task.id,
      move: request,
      optimistic: { queryKey: cardsQueryKey, data: next },
    });
    hold(move, next, request, (error) =>
      actions.current.toast({
        title: `Could not move ${task.identifier}`,
        description: errorMessage(error),
        variant: "danger",
        group: {
          key: "failed:move-task",
          title: (count) => `Could not move ${count} tasks`,
        },
      }),
    );
    return true;
  };

  const finishRef = useRef({ finishColumnDrag, finishCardDrag });
  finishRef.current = { finishColumnDrag, finishCardDrag };

  const onDragEnd = useCallback(
    ({ active }: DragEndEvent) => {
      const over = overRef.current;
      if (active.data.current?.type === "column") finishRef.current.finishColumnDrag(active, over);
      else finishRef.current.finishCardDrag(active, over);
      reset();
    },
    [reset],
  );

  /**
   * Holds a drop until the board has caught up with the pointer. A quick flick delivers the last move
   * and the release together, and dnd-kit would otherwise drop where the card was before that move. A
   * transition commits only after the more urgent render of the move, and that render's effects.
   */
  const [heldDrop, setHeldDrop] = useState<{ release: () => void } | null>(null);
  useEffect(() => heldDrop?.release(), [heldDrop]);
  const cancelDrop = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        startTransition(() => setHeldDrop({ release: () => resolve(false) }));
      }),
    [],
  );

  /** A drop can end with a click on the card under the pointer; that click shouldn't open it. */
  const justDropped = useCallback(
    () => dragListsRef.current !== null || Date.now() - lastDragEndRef.current < 250,
    [],
  );

  return {
    /** Moves a card without a drag: `list` is what column `key` should look like. */
    place,
    dragLists,
    activeTaskId,
    activeColumnKey,
    onDragStart,
    onDragOver,
    onDragEnd,
    cancelDrop,
    onDragCancel: reset,
    justDropped,
  };
}
