import { DndContext, DragOverlay } from "@dnd-kit/core";
import { horizontalListSortingStrategy, SortableContext } from "@dnd-kit/sortable";
import type { BoardCards, BoardProperty, Task } from "@taskboard/client";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import { useMultiUser } from "../../api/hooks";
import { cn } from "../../lib/cn";
import type { DueOptions } from "../../lib/date";
import { isGone } from "../../lib/settling";
import { useSettling } from "../../lib/useSettling";
import { useStableTaskCompletion } from "../../lib/useTaskCompletion";
import { AddStageColumn } from "./AddStageColumn";
import { CardMotion } from "./CardMotion";
import { DragTilt } from "./DragTilt";
import { type CardFilter, filterCards } from "./filters";
import { type CardEntry, KanbanColumn, type KanbanColumnModel } from "./KanbanColumn";
import { type KanbanSnapshot, useKanbanDnd } from "./kanbanDnd";
import { CARD_PREFIX, COLUMN_PREFIX, columnKeyOf, findContainer, type Lists } from "./kanbanIds";
import { usePendingMoves } from "./pendingMoves";
import { DeleteStageDialog, type StageRef } from "./StageDialogs";
import { CardContext, TaskCardOverlay } from "./TaskCard";
import { useCardKeys } from "./useCardKeys";
import { useKanbanDrag } from "./useKanbanDrag";
import { useReducedMotion } from "./useReducedMotion";

export interface KanbanBoardProps {
  boardId: string;
  cards: BoardCards;
  /** The exact cache key `cards` was read from, for optimistic writes. */
  cardsQueryKey: readonly unknown[];
  /** Filtering the server didn't do; null shows every card it returned. */
  cardFilter: CardFilter | null;
  filtered: boolean;
  /** Changes with the filters: what they hide or show doesn't move. */
  filterKey: string;
  /** The property the board is filtered by, shown on every card. */
  filterProperty: BoardProperty | null;
  dueOpts: DueOptions;
  onOpenTask: (identifier: string) => void;
}

const SCREEN_READER_INSTRUCTIONS = {
  draggable:
    "To move a task, press shift with an arrow key. To carry a task or stage, press space. While dragging, use the arrow keys to move it, then press space or enter to drop it, or escape to cancel. Press enter on a task to open it.",
};

function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

function sameEntries(a: CardEntry[], b: CardEntry[]): boolean {
  return (
    a.length === b.length &&
    a.every((entry, i) => {
      const other = b[i];
      return (
        entry.item === other?.item &&
        entry.state === other.state &&
        entry.tinted === other.tinted &&
        entry.isElsewhere === other.isElsewhere
      );
    })
  );
}

function sameColumn(a: KanbanColumnModel, b: KanbanColumnModel): boolean {
  return a.name === b.name && a.color === b.color && a.count === b.count && a.stageId === b.stageId;
}

/**
 * Keeps per-key values referentially stable while they are shallowly equal, so memoized columns
 * skip renders when an unrelated column or the cache changes.
 */
function useStableByKey<T>(next: Record<string, T>, same: (a: T, b: T) => boolean): Record<string, T> {
  const previous = useRef<Record<string, T>>({});
  return useMemo(() => {
    const stable: Record<string, T> = {};
    for (const [key, value] of Object.entries(next)) {
      const old = previous.current[key];
      stable[key] = old !== undefined && same(old, value) ? old : value;
    }
    previous.current = stable;
    return stable;
  }, [next, same]);
}

export const KanbanBoard = memo(function KanbanBoard({
  boardId,
  cards: serverCards,
  cardsQueryKey,
  cardFilter,
  filtered,
  filterKey,
  filterProperty,
  dueOpts,
  onOpenTask,
}: KanbanBoardProps) {
  const { cards, hold } = usePendingMoves(serverCards);
  const reducedMotion = useReducedMotion();
  const addStageRef = useRef<HTMLInputElement>(null);
  const [deleting, setDeleting] = useState<StageRef | null>(null);

  const freshColumns = useMemo(() => {
    const byKey: Record<string, KanbanColumnModel> = {};
    for (const col of cards.columns) {
      const key = columnKeyOf(col.stageId);
      byKey[key] = {
        key,
        stageId: col.stageId,
        name: col.name ?? "No stage",
        color: col.color,
        count: col.count,
      };
    }
    return byKey;
  }, [cards]);
  const columnByKey = useStableByKey(freshColumns, sameColumn);
  const columns = useMemo(() => Object.values(columnByKey), [columnByKey]);
  const stagePositions = useMemo(() => {
    const positions = new Map<string, { index: number; count: number }>();
    const staged = columns.filter((col) => col.stageId);
    for (const [index, col] of staged.entries()) {
      positions.set(col.key, { index, count: staged.length });
    }
    return positions;
  }, [columns]);
  const stages = useMemo(
    () => columns.flatMap((col) => (col.stageId ? [{ id: col.stageId, name: col.name }] : [])),
    [columns],
  );
  const columnIds = useMemo(
    () => columns.filter((c) => c.stageId).map((c) => `${COLUMN_PREFIX}${c.key}`),
    [columns],
  );
  const taskById = useMemo(() => {
    const map = new Map<string, Task>();
    for (const col of cards.columns) for (const task of col.tasks) map.set(task.id, task);
    return map;
  }, [cards]);
  const topPositions = useMemo(() => {
    const byKey: Record<string, number | undefined> = {};
    for (const col of cards.columns) {
      const first = col.tasks[0]?.position;
      byKey[columnKeyOf(col.stageId)] = first !== undefined ? first - 1000 : undefined;
    }
    return byKey;
  }, [cards]);
  const freshBaseLists = useMemo(() => {
    const lists: Lists = {};
    for (const col of cards.columns) {
      lists[columnKeyOf(col.stageId)] = filterCards(col.tasks, cardFilter).map((t) => t.id);
    }
    return lists;
  }, [cards, cardFilter]);
  const baseLists = useStableByKey(freshBaseLists, sameItems);

  const snapshot = useRef<KanbanSnapshot>({ lists: baseLists, columns, taskById });
  const { sensors, collisionDetection, announcements } = useKanbanDnd(snapshot);
  const drag = useKanbanDrag({ boardId, cards, cardsQueryKey, cardFilter, hold, baseLists }, snapshot);
  const lists = drag.dragLists ?? baseLists;
  snapshot.current = { lists, columns, taskById };

  const freshColumnTasks = useMemo(() => {
    const byKey: Record<string, Task[]> = {};
    for (const [key, ids] of Object.entries(lists)) {
      byKey[key] = ids.flatMap((id) => {
        const task = taskById.get(id);
        return task ? [task] : [];
      });
    }
    return byKey;
  }, [lists, taskById]);
  const columnTasks = useStableByKey(freshColumnTasks, sameItems);

  const isDragging = drag.activeTaskId !== null || drag.activeColumnKey !== null;
  const settled = useSettling<Task>(columnTasks, { resetKey: `${boardId} ${filterKey}`, paused: isDragging });
  const freshEntries = useMemo(() => {
    const live = new Set(Object.values(columnTasks).flatMap((tasks) => tasks.map((task) => task.id)));
    const byKey: Record<string, CardEntry[]> = {};
    for (const [key, entries] of Object.entries(settled.shown)) {
      byKey[key] = entries.map((entry) => ({
        ...entry,
        tinted: !isGone(entry) && settled.tinted.has(entry.item.id),
        isElsewhere: entry.state === "closing" && live.has(entry.item.id),
      }));
    }
    return byKey;
  }, [settled, columnTasks]);
  const columnEntries = useStableByKey(freshEntries, sameEntries);

  const { justDropped } = drag;
  const openTask = useCallback(
    (identifier: string) => {
      if (!justDropped()) onOpenTask(identifier);
    },
    [justDropped, onOpenTask],
  );
  const onDeleteStage = useCallback((col: KanbanColumnModel) => {
    if (col.stageId) setDeleting({ id: col.stageId, name: col.name, count: col.count });
  }, []);
  const onAddStage = useCallback(() => {
    addStageRef.current?.scrollIntoView({ block: "nearest", inline: "end" });
    addStageRef.current?.focus();
  }, []);

  const onToggleDone = useStableTaskCompletion();
  const multiUser = useMultiUser();
  const cardContext = useMemo(
    () => ({ onToggleDone, filterProperty, multiUser }),
    [onToggleDone, filterProperty, multiUser],
  );
  const { onFocusCapture, boardRef } = useCardKeys(snapshot, isDragging, drag.place);

  const activeTask = drag.activeTaskId ? (taskById.get(drag.activeTaskId) ?? null) : null;
  const activeColumn = drag.activeColumnKey ? (columnByKey[drag.activeColumnKey] ?? null) : null;
  const dragging = Boolean(activeTask || activeColumn);
  const highlightedKey = activeTask ? findContainer(`${CARD_PREFIX}${activeTask.id}`, lists) : null;
  const activeColumnModel = highlightedKey ? (columnByKey[highlightedKey] ?? null) : null;
  const activeStagePosition = highlightedKey ? stagePositions.get(highlightedKey) : undefined;
  const activeStage =
    activeColumnModel?.stageId && activeStagePosition
      ? {
          index: activeStagePosition.index,
          count: activeStagePosition.count,
          color: activeColumnModel.color,
          name: activeColumnModel.name,
        }
      : null;

  return (
    <CardContext.Provider value={cardContext}>
      <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
        onDragStart={drag.onDragStart}
        onDragOver={drag.onDragOver}
        cancelDrop={drag.cancelDrop}
        onDragEnd={drag.onDragEnd}
        onDragCancel={drag.onDragCancel}
        accessibility={{ announcements, screenReaderInstructions: SCREEN_READER_INSTRUCTIONS }}
      >
        <div
          ref={boardRef}
          data-kanban-scroller
          onFocusCapture={onFocusCapture}
          className={cn(
            "flex h-full min-h-0 scroll-px-5 items-stretch gap-3 overflow-x-auto overscroll-x-contain px-5 pb-2",
            dragging ? "snap-none" : "snap-x snap-mandatory sm:snap-none",
          )}
        >
          <SortableContext items={columnIds} strategy={horizontalListSortingStrategy}>
            {columns.map((column) => (
              <KanbanColumn
                key={column.key}
                boardId={boardId}
                column={column}
                stageIndex={stagePositions.get(column.key)?.index ?? null}
                stageCount={stagePositions.get(column.key)?.count ?? 0}
                tasks={columnTasks[column.key] ?? EMPTY_TASKS}
                entries={columnEntries[column.key] ?? EMPTY_ENTRIES}
                dueOpts={dueOpts}
                onOpenTask={openTask}
                onDeleteStage={onDeleteStage}
                onAddStage={onAddStage}
                topPosition={topPositions[column.key]}
                filtered={filtered}
                dragDisabled={false}
                highlighted={dragging && highlightedKey === column.key}
              />
            ))}
          </SortableContext>
          <AddStageColumn ref={addStageRef} boardId={boardId} />
          <CardMotion boardRef={boardRef} view={settled} />
        </div>

        <DragOverlay
          dropAnimation={
            reducedMotion
              ? null
              : {
                  duration: 120,
                  easing: "cubic-bezier(.2,.8,.2,1)",
                  // Keep the slot card hidden until the overlay has settled so the two never overlap
                  // for a frame; restore it just after the animation tears the overlay copy down.
                  sideEffects: ({ active }) => {
                    const node = active.node;
                    const previous = node.style.opacity;
                    node.style.opacity = "0";
                    return () => {
                      window.setTimeout(() => {
                        if (node.isConnected) node.style.opacity = previous;
                      }, 0);
                    };
                  },
                }
          }
        >
          {activeTask ? (
            <DragTilt disabled={reducedMotion}>
              <TaskCardOverlay task={activeTask} dueOpts={dueOpts} stage={activeStage} />
            </DragTilt>
          ) : activeColumn ? (
            <ColumnOverlay column={activeColumn} />
          ) : null}
        </DragOverlay>

        <DeleteStageDialog
          key={deleting?.id ?? "none"}
          boardId={boardId}
          stage={deleting}
          stages={stages}
          onOpenChange={(open) => !open && setDeleting(null)}
        />
      </DndContext>
    </CardContext.Provider>
  );
});

const EMPTY_TASKS: Task[] = [];
const EMPTY_ENTRIES: CardEntry[] = [];

const ColumnOverlay = memo(function ColumnOverlay({ column }: { column: KanbanColumnModel }) {
  return (
    <div className="flex h-24 w-[min(20rem,calc(100vw-3rem))] cursor-grabbing flex-col rounded-[var(--radius-lg)] border border-border-strong bg-surface-subtle px-3 py-2 shadow-[var(--tb-shadow-pop)]">
      <span className="text-sm font-semibold text-ink">{column.name}</span>
      <span className="text-xs text-ink-muted">{column.count} tasks</span>
    </div>
  );
});
