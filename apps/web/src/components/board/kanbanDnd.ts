import {
  type Announcements,
  type CollisionDetection,
  closestCenter,
  type KeyboardCoordinateGetter,
  KeyboardSensor,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  type UniqueIdentifier,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import type { Task } from "@taskboard/client";
import { type RefObject, useCallback, useMemo } from "react";
import type { KanbanColumnModel } from "./KanbanColumn";
import {
  CARD_PREFIX,
  COLUMN_PREFIX,
  columnKeyFromId,
  findContainer,
  isColumnId,
  type Lists,
  nearestColumn,
  taskIdFromId,
  UNSTAGED_KEY,
} from "./kanbanIds";

/** Live board state for the dnd callbacks, read through a ref so the callbacks never change. */
export type KanbanSnapshot = {
  lists: Lists;
  columns: KanbanColumnModel[];
  taskById: Map<string, Task>;
};

/**
 * Sensors, collision detection and screen reader announcements for the board. Everything reads the
 * board through `snapshot`, so the returned values are stable across renders.
 */
export function useKanbanDnd(snapshot: RefObject<KanbanSnapshot>) {
  // Left/Right moves a card to the neighbouring stage, next to the card at the same height. The
  // default sortable getter compares raw rects and can pick a card in the same column instead.
  const coordinateGetter: KeyboardCoordinateGetter = useCallback(
    (event, args) => {
      const { context } = args;
      const horizontal = event.code === "ArrowLeft" || event.code === "ArrowRight";
      const type = context.active?.data.current?.type;
      if (!horizontal || !context.active) return sortableKeyboardCoordinates(event, args);
      event.preventDefault();
      const rect = context.collisionRect;
      if (!rect) return undefined;
      const { lists, columns } = snapshot.current;
      const order = columns.filter((c) => c.stageId).map((c) => c.key);
      const step = event.code === "ArrowRight" ? 1 : -1;
      if (type === "column") {
        // Columns step one slot at a time; the over column is where the dragged one currently sits.
        const overKey = context.over ? columnKeyFromId(context.over.id) : columnKeyFromId(context.active.id);
        const neighbour = order[order.indexOf(overKey) + step];
        const neighbourRect = neighbour ? context.droppableRects.get(`${COLUMN_PREFIX}${neighbour}`) : null;
        return neighbourRect ? { x: neighbourRect.left, y: rect.top } : undefined;
      }
      if (type !== "card") return undefined;
      const from = findContainer(context.active.id, lists);
      const nextKey = order[order.indexOf(from ?? "") + step];
      if (!from || !nextKey) return undefined;
      const columnRect = context.droppableRects.get(`${COLUMN_PREFIX}${nextKey}`);
      if (!columnRect) return undefined;
      const centerY = rect.top + rect.height / 2;
      let best: { left: number; top: number } | null = null;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const id of lists[nextKey] ?? []) {
        const cardRect = context.droppableRects.get(`${CARD_PREFIX}${id}`);
        if (!cardRect) continue;
        const distance = Math.abs(cardRect.top + cardRect.height / 2 - centerY);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = cardRect;
        }
      }
      return best ? { x: best.left, y: best.top } : { x: columnRect.left + 6, y: columnRect.top + 88 };
    },
    [snapshot],
  );

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter,
      keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] },
    }),
  );

  const collisionDetection: CollisionDetection = useCallback(
    (args) => {
      if (args.active.data.current?.type === "column") {
        return closestCenter({
          ...args,
          droppableContainers: args.droppableContainers.filter(
            (c) => c.data.current?.type === "column" && c.data.current.columnKey !== UNSTAGED_KEY,
          ),
        });
      }
      // The column comes from the pointer and the column rects alone. Cards must not decide it: moving
      // the dragged card between columns moves them, which could pick the other column again, forever.
      const { left, width } = args.collisionRect;
      const rects = [...args.droppableRects].filter(
        ([id]) => isColumnId(id) && columnKeyFromId(id) !== UNSTAGED_KEY,
      );
      const columnId = nearestColumn(args.pointerCoordinates?.x ?? left + width / 2, rects);
      if (columnId === null) return [];
      const ids = new Set(snapshot.current.lists[columnKeyFromId(columnId)] ?? []);
      const cards = {
        ...args,
        droppableContainers: args.droppableContainers.filter(
          (c) => c.data.current?.type === "card" && ids.has(taskIdFromId(c.id)),
        ),
      };
      const hit = pointerWithin(cards)[0] ?? closestCenter(cards)[0];
      return [hit ?? { id: columnId }];
    },
    [snapshot],
  );

  const announcements: Announcements = useMemo(() => {
    /** "Doing, position 2 of 5" for where a card is, or would land when dropped on `targetId`. */
    const describePosition = (activeId: UniqueIdentifier, targetId: UniqueIdentifier = activeId) => {
      const { lists, columns } = snapshot.current;
      const key = findContainer(targetId, lists);
      const column = columns.find((c) => c.key === key);
      if (!key || !column) return "";
      const ids = lists[key] ?? [];
      const activeIndex = ids.indexOf(taskIdFromId(activeId));
      const index = isColumnId(targetId)
        ? activeIndex >= 0
          ? activeIndex
          : ids.length
        : ids.indexOf(taskIdFromId(targetId));
      const total = activeIndex >= 0 ? ids.length : ids.length + 1;
      return `${column.name}, position ${Math.max(1, index + 1)} of ${Math.max(1, total)}`;
    };
    const labelOf = (id: UniqueIdentifier, type: unknown) => {
      const { columns, taskById } = snapshot.current;
      if (type === "column") return `Stage ${columns.find((c) => c.key === columnKeyFromId(id))?.name ?? ""}`;
      return `Task ${taskById.get(taskIdFromId(id))?.identifier ?? ""}`;
    };
    return {
      onDragStart: ({ active }) =>
        active.data.current?.type === "column"
          ? `Picked up ${labelOf(active.id, "column")}.`
          : `Picked up ${labelOf(active.id, "card")} in ${describePosition(active.id)}.`,
      onDragOver: ({ active, over }) => {
        if (!over) return `${labelOf(active.id, active.data.current?.type)} is no longer over a drop target.`;
        if (active.data.current?.type === "column") {
          const { columns } = snapshot.current;
          const index = columns.findIndex((c) => c.key === columnKeyFromId(over.id));
          return `${labelOf(active.id, "column")} moved to position ${index + 1} of ${columns.length}.`;
        }
        return `${labelOf(active.id, "card")} is over ${describePosition(active.id, over.id)}.`;
      },
      onDragEnd: ({ active, over }) => {
        if (!over) return `${labelOf(active.id, active.data.current?.type)} dropped. It stays where it was.`;
        if (active.data.current?.type === "column") return `${labelOf(active.id, "column")} dropped.`;
        return `${labelOf(active.id, "card")} dropped in ${describePosition(active.id, over.id)}.`;
      },
      onDragCancel: ({ active }) =>
        `Moving ${labelOf(active.id, active.data.current?.type)} was cancelled. It returned to where it was.`,
    };
  }, [snapshot]);

  return { sensors, collisionDetection, announcements };
}
