import { type FocusEvent, type RefObject, useCallback, useRef } from "react";
import { noteMotion } from "../../lib/motion";
import {
  type Direction,
  focusedTaskId,
  focusRowElement,
  useKeptFocus,
  useTaskSurface,
} from "../../lib/taskFocus";
import type { KanbanSnapshot } from "./kanbanDnd";

/** The board's side of the shared task keys: which card is next, and where Shift with an arrow puts one. */
export function useCardKeys(
  snapshot: RefObject<KanbanSnapshot>,
  dragging: boolean,
  place: (taskId: string, columnKey: string, list: string[]) => boolean,
) {
  const boardRef = useRef<HTMLDivElement>(null);
  const lastFocused = useRef<string | null>(null);
  const kept = useKeptFocus(boardRef);

  const cardEl = (taskId: string) =>
    boardRef.current?.querySelector<HTMLElement>(`[data-task-id="${taskId}"]:not([inert])`) ?? null;
  const focusCard = (taskId: string | undefined) => void (taskId && focusRowElement(cardEl(taskId)));
  const middle = (taskId: string) => {
    const rect = cardEl(taskId)?.getBoundingClientRect();
    return rect ? rect.top + rect.height / 2 : 0;
  };

  const step = (direction: Direction) => {
    const { lists, columns } = snapshot.current;
    const filled = columns.map((col) => lists[col.key] ?? []).filter((ids) => ids.length > 0);
    const current = focusedTaskId() ?? lastFocused.current ?? "";
    const columnIndex = filled.findIndex((ids) => ids.includes(current));
    const column = filled[columnIndex];
    if (!column) return focusCard(filled[0]?.[0]);
    if (direction === "up" || direction === "down") {
      return focusCard(column[column.indexOf(current) + (direction === "down" ? 1 : -1)]);
    }
    // Land on the card at the same height, wherever the neighbouring column is scrolled to.
    const top = cardEl(current)?.getBoundingClientRect().top ?? 0;
    const distance = (id: string) => Math.abs((cardEl(id)?.getBoundingClientRect().top ?? 0) - top);
    const neighbour = filled[columnIndex + (direction === "right" ? 1 : -1)];
    if (neighbour) focusCard(neighbour.reduce((best, id) => (distance(id) < distance(best) ? id : best)));
  };

  const move = (id: string, direction: Direction): string | null => {
    const { lists, columns, taskById } = snapshot.current;
    const from = columns.findIndex((col) => lists[col.key]?.includes(id));
    const isSideways = direction === "left" || direction === "right";
    const target = columns[isSideways ? from + (direction === "right" ? 1 : -1) : from];
    if (from < 0 || !target?.stageId) return null;
    const list = lists[target.key] ?? [];
    const next = list.filter((other) => other !== id);
    let index: number;
    if (isSideways) {
      // At the same height, so it slides straight across.
      const height = middle(id);
      index = next.findIndex((other) => middle(other) > height - 1);
      if (index < 0) index = next.length;
    } else {
      index = list.indexOf(id) + (direction === "down" ? 1 : -1);
      if (index < 0 || index > next.length) return null;
    }
    next.splice(index, 0, id);
    noteMotion(id, "move");
    if (!place(id, target.key, next)) return null;
    const name = taskById.get(id)?.identifier ?? "Task";
    return `${name} moved to ${target.name}, position ${index + 1} of ${next.length}`;
  };

  useTaskSurface({ place: "board", step, move, restoreFocus: kept.restore, busy: () => dragging });

  const onFocusCapture = useCallback((event: FocusEvent) => {
    const id = (event.target as HTMLElement).dataset.taskId;
    if (id) lastFocused.current = id;
  }, []);

  return { boardRef, onFocusCapture };
}
