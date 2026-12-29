import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Task } from "@taskboard/client";
import { GripVertical, MoreHorizontal, Palette, Pencil, Plus, Trash2 } from "lucide-react";
import { type KeyboardEvent, memo, type ReactNode, useMemo, useState } from "react";
import { useUpdateStage } from "../../api/board-hooks";
import { errorMessage } from "../../api/client";
import { cn } from "../../lib/cn";
import type { DueOptions } from "../../lib/date";
import type { Entry } from "../../lib/settling";
import { useTypedText } from "../../lib/unsavedTexts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  useToast,
} from "../../ui";
import { StageIcon, type TaskStage } from "../StageIcon";
import { CARD_PREFIX, COLUMN_PREFIX } from "./kanbanIds";
import { QuickAdd, QuickAddButton, QuickAddLine, useQuickAddSlot } from "./QuickAdd";
import { SortableTaskCard } from "./TaskCard";
import { ColorSwatches } from "./TaskMeta";

/** `isElsewhere`: only the gap it left; the card itself slides to its new column. */
export type CardEntry = Entry<Task> & { tinted?: boolean; isElsewhere?: boolean };

export type KanbanColumnModel = {
  key: string;
  stageId: string | null;
  name: string;
  color: string | null;
  /** Cards in the column that match the server-side filters, before the text filter. */
  count: number;
};

export interface KanbanColumnProps {
  boardId: string;
  column: KanbanColumnModel;
  /** Zero-based position among the board's stages, or null for the unstaged column. */
  stageIndex: number | null;
  stageCount: number;
  tasks: Task[];
  /** The cards to draw: `tasks`, and those that are still on their way out. */
  entries: CardEntry[];
  dueOpts: DueOptions;
  onOpenTask: (identifier: string) => void;
  onDeleteStage: (column: KanbanColumnModel) => void;
  onAddStage: () => void;
  /** Position that puts a quick-added task above the first card. */
  topPosition?: number;
  filtered: boolean;
  dragDisabled: boolean;
  /** The column the dragged card currently sits in. */
  highlighted: boolean;
}

/**
 * A stage column. The column's own sortable hook re-renders it on every drag-over change, so the
 * header and the card list are memoized children that only re-render when their props change.
 *
 * The section spans the board's height so a card can be dropped anywhere below a short column; the
 * visible box inside it is only as tall as its cards.
 */
export const KanbanColumn = memo(function KanbanColumn({
  boardId,
  column,
  stageIndex,
  stageCount,
  tasks,
  entries,
  dueOpts,
  onOpenTask,
  onDeleteStage,
  onAddStage,
  topPosition,
  filtered,
  dragDisabled,
  highlighted,
}: KanbanColumnProps) {
  const unstaged = column.stageId === null;
  const stage = useMemo<TaskStage | null>(
    () =>
      column.stageId && stageIndex !== null && stageCount > 0
        ? { index: stageIndex, count: stageCount, color: column.color, name: column.name }
        : null,
    [column.stageId, column.color, column.name, stageIndex, stageCount],
  );
  const adding = useQuickAddSlot(boardId, column.stageId);
  const data = useMemo(() => ({ type: "column" as const, columnKey: column.key }), [column.key]);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({
      id: `${COLUMN_PREFIX}${column.key}`,
      data,
      disabled: unstaged || dragDisabled,
    });

  return (
    <section
      ref={setNodeRef}
      aria-label={`${column.name} stage`}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "flex w-[min(20rem,calc(100vw-3rem))] shrink-0 snap-start flex-col",
        isDragging && "opacity-40",
      )}
    >
      <div
        className={cn(
          "flex min-h-0 flex-col rounded-[var(--radius-lg)] border transition-colors duration-100",
          "bg-column",
          highlighted ? "border-accent/60" : "border-border",
        )}
      >
        <header className="group/col relative flex h-10 shrink-0 items-center gap-1.5 pl-[22px] pr-3 pointer-coarse:pr-0.5">
          {!unstaged && (
            <button
              type="button"
              ref={setActivatorNodeRef}
              {...attributes}
              {...listeners}
              aria-label={`Reorder ${column.name} stage`}
              aria-roledescription="Draggable stage"
              className="absolute left-0.5 top-1/2 flex h-6 w-4 -translate-y-1/2 shrink-0 cursor-grab touch-none items-center justify-center rounded-[var(--radius-sm)] text-ink-muted/70 opacity-0 transition-opacity duration-100 hover:text-ink-secondary focus-visible:opacity-100 active:cursor-grabbing group-hover/col:opacity-70"
            >
              <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
          <ColumnTitle
            boardId={boardId}
            column={column}
            stageIndex={stageIndex}
            stageCount={stageCount}
            shown={tasks.length}
            filtered={filtered}
            onDeleteStage={onDeleteStage}
            onAddStage={onAddStage}
            onAddTask={adding.start}
          />
        </header>

        {column.stageId && adding.open && (
          <div className="shrink-0 px-2 pb-2 pt-0.5">
            <QuickAdd
              boardId={boardId}
              stageId={column.stageId}
              stageName={column.name}
              position={topPosition}
              inputRef={adding.inputRef}
              onCancel={adding.cancel}
              onLeaveEmpty={adding.leaveEmpty}
            />
          </div>
        )}

        <ColumnCards
          columnKey={column.key}
          tasks={tasks}
          entries={entries}
          stage={stage}
          dueOpts={dueOpts}
          onOpenTask={onOpenTask}
          dragDisabled={dragDisabled}
          empty={
            filtered ? (
              <p className="px-2.5 py-1.5 text-xs text-ink-muted">No matching tasks</p>
            ) : column.stageId && !adding.open ? (
              <QuickAddLine onClick={adding.start} className="px-2.5" />
            ) : null
          }
        />
      </div>
    </section>
  );
});

const ColumnTitle = memo(function ColumnTitle({
  boardId,
  column,
  stageIndex,
  stageCount,
  shown,
  filtered,
  onDeleteStage,
  onAddStage,
  onAddTask,
}: {
  boardId: string;
  column: KanbanColumnModel;
  stageIndex: number | null;
  stageCount: number;
  shown: number;
  filtered: boolean;
  onDeleteStage: (column: KanbanColumnModel) => void;
  onAddStage: () => void;
  onAddTask: () => void;
}) {
  const unstaged = column.stageId === null;
  const [renaming, setRenaming] = useState(false);
  const [typedName, setTypedName] = useState(column.name);
  useTypedText("Stage name", renaming && typedName !== column.name ? typedName : "");
  const [menuOpen, setMenuOpen] = useState(false);
  const updateStage = useUpdateStage(boardId);
  const { toast } = useToast();
  const failed = (title: string) => (error: unknown) =>
    toast({
      title,
      description: errorMessage(error),
      variant: "danger",
      group: {
        key: "failed:stage",
        title: (count) => (count > 1 ? `Could not update ${count} stages` : "Could not update the stage"),
      },
    });

  const saveName = (value: string) => {
    setRenaming(false);
    const name = value.trim();
    if (column.stageId && name && name !== column.name) {
      updateStage.mutate(
        { id: column.stageId, patch: { name } },
        { onError: failed("Could not rename the stage") },
      );
    }
  };

  const onRenameKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      saveName(event.currentTarget.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setRenaming(false);
    }
  };

  // The server already filtered `count`; a client-side refinement can show fewer.
  const countLabel = filtered && shown !== column.count ? `${shown} of ${column.count}` : String(shown);

  return (
    <>
      {column.stageId && stageIndex !== null ? (
        <StageIcon index={stageIndex} count={stageCount} color={column.color} />
      ) : (
        <span
          aria-hidden="true"
          className="h-2 w-2 shrink-0 rounded-full bg-ink-muted/50"
          style={column.color ? { backgroundColor: column.color } : undefined}
        />
      )}
      {renaming ? (
        <input
          // biome-ignore lint/a11y/noAutofocus: the field appears because the user chose Rename
          autoFocus
          defaultValue={column.name}
          onFocus={() => setTypedName(column.name)}
          onChange={(event) => setTypedName(event.target.value)}
          onBlur={(event) => saveName(event.currentTarget.value)}
          onKeyDown={onRenameKey}
          aria-label="Stage name"
          className="h-7 min-w-0 flex-1 rounded-[var(--radius-md)] border border-accent bg-surface px-1.5 text-sm font-semibold text-ink outline-none ring-2 ring-accent/25"
        />
      ) : (
        <h2
          className="min-w-0 truncate text-sm font-semibold text-ink"
          onDoubleClick={() => !unstaged && setRenaming(true)}
        >
          {column.name}
        </h2>
      )}
      <span className="shrink-0 text-xs tabular-nums text-ink-muted">{countLabel}</span>
      {!unstaged && (
        <span className="ml-auto flex shrink-0 items-center">
          <QuickAddButton stageName={column.name} onClick={onAddTask} />
          <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`${column.name} stage options`}
                className="mr-0.5 inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-md)] text-ink-muted hover:bg-surface-hover hover:text-ink pointer-coarse:mr-0 pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]"
              >
                <MoreHorizontal
                  className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
                  aria-hidden="true"
                />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem onSelect={() => setRenaming(true)}>
                <Pencil className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                Rename
              </DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <Palette className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                  Color
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-auto p-2">
                  <ColorSwatches
                    allowNone
                    value={column.color}
                    onChange={(color) => {
                      setMenuOpen(false);
                      if (column.stageId) {
                        updateStage.mutate(
                          { id: column.stageId, patch: { color } },
                          { onError: failed("Could not recolor the stage") },
                        );
                      }
                    }}
                  />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuItem onSelect={onAddStage}>
                <Plus className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                Add stage
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem danger onSelect={() => onDeleteStage(column)}>
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Delete stage…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      )}
    </>
  );
});

const ColumnCards = memo(function ColumnCards({
  columnKey,
  tasks,
  entries,
  stage,
  dueOpts,
  onOpenTask,
  dragDisabled,
  empty,
}: {
  columnKey: string;
  tasks: Task[];
  entries: CardEntry[];
  stage: TaskStage | null;
  dueOpts: DueOptions;
  onOpenTask: (identifier: string) => void;
  dragDisabled: boolean;
  empty: ReactNode;
}) {
  const items = useMemo(() => tasks.map((t) => `${CARD_PREFIX}${t.id}`), [tasks]);
  return (
    <SortableContext id={columnKey} items={items} strategy={verticalListSortingStrategy}>
      {/* Isolated, so a card that makes room goes behind its neighbours but not behind the column. */}
      <div
        data-task-list
        className="tb-scroll-thin isolate flex min-h-0 flex-col gap-2 overflow-y-auto pl-2 pr-[calc(8px-var(--tb-gutter))] pb-2 pt-0.5 [scrollbar-gutter:stable]"
      >
        {entries.map(({ item: task, state, tinted, isElsewhere }) =>
          isElsewhere ? (
            <div key={task.id} data-ghost={task.id} data-spacer="" aria-hidden="true" className="shrink-0" />
          ) : (
            <SortableTaskCard
              key={task.id}
              task={task}
              dueOpts={dueOpts}
              stage={stage}
              onOpen={onOpenTask}
              disabled={dragDisabled}
              gone={state === "held" || state === "closing"}
              tinted={tinted}
            />
          ),
        )}
        {tasks.length === 0 && entries.every(({ state }) => state === "closing") && empty}
      </div>
    </SortableContext>
  );
});
