import type { DragEndEvent, DragOverEvent, DragStartEvent } from "@dnd-kit/core";
import { arrayMove } from "@dnd-kit/sortable";
import { useQueryClient } from "@tanstack/react-query";
import type { BoardCards, Task, TaskMove } from "@taskboard/client";
import { type RefObject, startTransition, useCallback, useEffect, useRef, useState } from "react";
import { useMoveCard, useReorderStages } from "../../api/board-hooks";
import { errorMessage, isApiError } from "../../api/client";
import { useMoveTask } from "../../api/hooks";
import { findTaskInCaches } from "../../api/hooks/taskCaches";
import { apiOf } from "../../api/scope";
import { useCoarsePointer } from "../../lib/useMediaQuery";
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

/** Where a card was before a move: its stage, position and neighbours there. */
export type CardPlace = {
  boardId?: string | null;
  stageId: string | null;
  position: number;
  /** The card just before it, and just after it, in that stage. */
  afterId: string | null;
  beforeId: string | null;
};

export type PlaceNeighbour = { boardId?: string | null; stageId: string | null; status?: string };

/**
 * How to move a card back to `before`. It goes between the same neighbours while they are all still
 * open in that stage of the same board; when one is gone it falls back to the old position number.
 */
export function restorePlace(
  before: CardPlace,
  findNeighbour: (id: string) => PlaceNeighbour | undefined,
): TaskMove | null {
  const { stageId } = before;
  if (!stageId) return null;
  const after = before.afterId ? findNeighbour(before.afterId) : undefined;
  const next = before.beforeId ? findNeighbour(before.beforeId) : undefined;
  const isNeighbour = (neighbour: PlaceNeighbour | undefined) =>
    Boolean(
      neighbour &&
        neighbour.stageId === stageId &&
        (neighbour.status === undefined || neighbour.status === "open") &&
        (before.boardId == null || neighbour.boardId == null || neighbour.boardId === before.boardId),
    );
  const afterOk = !before.afterId || isNeighbour(after);
  const nextOk = !before.beforeId || isNeighbour(next);
  if (afterOk && nextOk) {
    if (before.afterId) return { stageId, afterId: before.afterId };
    if (before.beforeId) return { stageId, beforeId: before.beforeId };
  }
  return { stageId, position: before.position };
}

function placeOf(
  task: { id: string; boardId: string; stageId: string | null; position: number },
  cards: BoardCards,
): CardPlace {
  const column = cards.columns.find((col) => col.stageId === task.stageId);
  const ids = column?.tasks.map((item) => item.id) ?? [];
  const at = ids.indexOf(task.id);
  return {
    boardId: task.boardId,
    stageId: task.stageId,
    position: task.position,
    afterId: at > 0 ? (ids[at - 1] ?? null) : null,
    beforeId: at >= 0 && at < ids.length - 1 ? (ids[at + 1] ?? null) : null,
  };
}

const undoFailed = (error: unknown) => isApiError(error) && (error.status === 0 || error.status >= 500);

/**
 * Drag state of the board: which card or column is lifted, and the column lists while a card is
 * carried between columns. Handlers are stable; they read the latest props and lists through refs.
 */
export function useKanbanDrag(input: KanbanDragInput, snapshot: RefObject<KanbanSnapshot>) {
  const qc = useQueryClient();
  const touch = useCoarsePointer();
  const { toast, recordUndo, forgetUndo, dismiss } = useToast();
  const moveCard = useMoveCard();
  const moveTask = useMoveTask();
  const reorderStages = useReorderStages(input.boardId);

  const [dragLists, setDragLists] = useState<Lists | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [activeColumnKey, setActiveColumnKey] = useState<string | null>(null);

  const latest = useRef(input);
  latest.current = input;
  const actions = useRef({
    move: moveCard.move,
    reorder: reorderStages.mutateAsync,
    moveTask: moveTask.mutateAsync,
    toast,
    recordUndo,
    forgetUndo,
    dismiss,
  });
  actions.current = {
    move: moveCard.move,
    reorder: reorderStages.mutateAsync,
    moveTask: moveTask.mutateAsync,
    toast,
    recordUndo,
    forgetUndo,
    dismiss,
  };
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
    const before = ids;
    const after = arrayMove(ids, from, to);
    let settleSave!: (saved: boolean) => void;
    const saving = new Promise<boolean>((resolve) => {
      settleSave = resolve;
    });
    const key = actions.current.recordUndo({
      restored: "Stage order restored",
      run: async () => {
        if (!(await saving)) return false;
        try {
          await actions.current.reorder(before);
          return true;
        } catch (error) {
          if (undoFailed(error)) return "failed";
          actions.current.toast({
            title: "Could not undo",
            description: errorMessage(error),
            variant: "danger",
          });
          return false;
        }
      },
    });
    void actions.current
      .reorder(after)
      .then(() => settleSave(true))
      .catch((error: unknown) => {
        settleSave(false);
        actions.current.forgetUndo(key);
        actions.current.toast({
          title: "Could not reorder stages",
          description: errorMessage(error),
          variant: "danger",
          group: {
            key: "failed:stage",
            title: (count) => `Could not update ${count} stages`,
          },
        });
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
    const before = placeOf(task, cards);
    const fromName = cards.columns.find((col) => col.stageId === task.stageId)?.name ?? "the old stage";
    const next = applyMove(cards, move);
    if (next === cards) return false;
    const movedStage = task.stageId !== stageId;
    const request: TaskMove = { stageId, ...(afterId ? { afterId } : beforeId ? { beforeId } : {}) };
    let settleSave!: (saved: Task | null) => void;
    const saving = new Promise<Task | null>((resolve) => {
      settleSave = resolve;
    });
    const undo = async (): Promise<boolean | "failed"> => {
      const saved = await saving;
      if (!saved) return false;
      let current: Task;
      try {
        // From the server: the lists on screen may not have caught up with an earlier undo yet.
        current = await apiOf(qc).tasks.get(task.id);
      } catch (error) {
        if (undoFailed(error)) return "failed";
        return false;
      }
      if (current.stageId !== saved.stageId || current.status !== saved.status) {
        actions.current.toast({
          title: `${task.identifier} was changed since, so it was left alone`,
        });
        return false;
      }
      const back = restorePlace(before, (id) => {
        const neighbour = findTaskInCaches(qc, id);
        return neighbour
          ? { boardId: neighbour.boardId, stageId: neighbour.stageId, status: neighbour.status }
          : undefined;
      });
      if (!back) return false;
      try {
        await actions.current.moveTask({ idOrKey: task.id, move: back });
        return true;
      } catch (error) {
        if (!findTaskInCaches(qc, task.id) || (isApiError(error) && error.status === 404)) return false;
        if (undoFailed(error)) return "failed";
        actions.current.toast({
          title: "Could not undo",
          description: errorMessage(error),
          variant: "danger",
        });
        return false;
      }
    };
    const restored = `Moved ${task.identifier} back to ${fromName}`;
    let cleanup: () => void;
    if (movedStage && touch) {
      const toastId = actions.current.toast({
        title: `Moved to ${column.name}`,
        undoMessage: restored,
        action: { label: "Undo", onClick: undo },
      });
      cleanup = () => actions.current.dismiss(toastId);
    } else {
      const key = actions.current.recordUndo({ run: undo, restored });
      cleanup = () => actions.current.forgetUndo(key);
    }
    actions.current.move({
      boardId,
      idOrKey: task.id,
      move: request,
      optimistic: { queryKey: cardsQueryKey, data: next },
      onSuccess: (saved) => settleSave(saved),
    });
    hold(move, next, request, (error) => {
      settleSave(null);
      cleanup();
      actions.current.toast({
        title: `Could not move ${task.identifier}`,
        description: errorMessage(error),
        variant: "danger",
        group: {
          key: "failed:move-task",
          title: (count) => `Could not move ${count} tasks`,
        },
      });
    });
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
