import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { BoardProperty, PropertyValue, Task } from "@taskboard/client";
import { createContext, type KeyboardEvent, memo, useContext, useMemo } from "react";
import { formatPropertyValue } from "../../api/hooks/properties";
import { cn } from "../../lib/cn";
import type { DueOptions } from "../../lib/date";
import { ariaKeysFor } from "../../lib/taskKeys";
import { PILL_CLASS } from "../../ui/Badge";
import { Avatar } from "../Avatar";
import { StageCompleteButton, type TaskStage } from "../StageIcon";
import { DependencyPill } from "./DependencyPill";
import { CARD_PREFIX } from "./kanbanIds";
import {
  AgentChangedMark,
  DueChip,
  LabelDots,
  NeedsYouPill,
  PriorityIcon,
  RecurrenceIcon,
  SubtaskProgress,
} from "./TaskMeta";

export type CardContextValue = {
  onToggleDone: (task: Task, nextDone: boolean) => void;
  /** The property the board is filtered by; its value then shows on every card. */
  filterProperty: BoardProperty | null;
  /** More than one account exists, so assignee avatars show. */
  multiUser: boolean;
};

/** What every card on the board shares, read once by the board instead of once per card. */
export const CardContext = createContext<CardContextValue>({
  onToggleDone: () => {},
  filterProperty: null,
  multiUser: false,
});

/** Named labels only get the room the facts about the work leave: with four facts they become dots. */
const labelRoom = (facts: number) => (facts >= 4 ? 0 : facts === 3 ? 2 : 3);

/** The value a property filter matched, on the cards it left. */
function CardPropertyPill({
  task,
  property,
  dueOpts,
}: {
  task: Task;
  property: BoardProperty;
  dueOpts: DueOptions;
}) {
  const raw = task.properties?.[property.id] as PropertyValue | undefined;
  const label = `${property.name}: ${formatPropertyValue(property, raw, dueOpts) || "Empty"}`;
  return (
    <span
      title={label}
      className={cn(PILL_CLASS, "max-w-full border-border bg-surface-subtle text-ink-secondary")}
    >
      <span className="truncate">{label}</span>
    </span>
  );
}

/**
 * The card's content. Most urgent first: what waits for the owner, when it is due, how far it is,
 * what it waits for, and only then labels. Memoized apart from the sortable wrapper: dnd-kit re-renders every sortable
 * on each drag-over change, and this keeps that to the wrapper div.
 */
export const TaskCardBody = memo(function TaskCardBody({
  task,
  dueOpts,
  stage,
}: {
  task: Task;
  dueOpts: DueOptions;
  stage?: TaskStage | null;
}) {
  const done = task.status === "done";
  const { onToggleDone, filterProperty, multiUser } = useContext(CardContext);
  const facts = [
    task.needsYou,
    task.dueAt,
    task.progress.total > 0,
    task.openDependencies > 0,
    filterProperty,
  ].filter(Boolean).length;
  const hasFooter = facts > 0 || task.labels.length > 0;
  return (
    <>
      <div className="flex items-center gap-1.5">
        <StageCompleteButton
          task={task}
          stage={stage}
          onToggle={() => onToggleDone(task, !done)}
          className="-my-1 -ml-1"
        />
        <span className="text-2xs tabular-nums text-ink-muted">{task.identifier}</span>
        <span className="ml-auto flex items-center gap-1">
          <RecurrenceIcon recurrence={task.recurrence} />
          <AgentChangedMark changed={task.agentChanged} />
          <PriorityIcon priority={task.priority} />
          {multiUser && task.assignee && (
            <Avatar
              user={task.assignee}
              size="md"
              title={`Assigned to ${task.assignee.username}${task.assignee.disabled ? " (turned off)" : ""}`}
              label={`Assigned to ${task.assignee.username}${task.assignee.disabled ? " (turned off)" : ""}`}
            />
          )}
        </span>
      </div>
      <p
        className={cn(
          "mt-1 line-clamp-3 text-sm text-ink transition-colors duration-[140ms] [overflow-wrap:anywhere]",
          done && "text-ink-muted line-through decoration-ink-muted/60",
          !task.title && "italic text-ink-muted",
        )}
      >
        {task.title ?? "Untitled task"}
      </p>
      {hasFooter && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <NeedsYouPill needsYou={task.needsYou} />
          <DueChip task={task} dueOpts={dueOpts} />
          <SubtaskProgress progress={task.progress} />
          <DependencyPill task={task} />
          {filterProperty && <CardPropertyPill task={task} property={filterProperty} dueOpts={dueOpts} />}
          <LabelDots labels={task.labels} max={labelRoom(facts)} />
        </div>
      )}
    </>
  );
});

const cardBase = "block w-full rounded-[var(--radius-lg)] border px-3 py-2 text-left outline-none";

/** The lifted copy that follows the pointer while dragging. */
export const TaskCardOverlay = memo(function TaskCardOverlay({
  task,
  dueOpts,
  stage,
}: {
  task: Task;
  dueOpts: DueOptions;
  stage?: TaskStage | null;
}) {
  return (
    <div
      className={cn(
        cardBase,
        "cursor-grabbing border-border-strong bg-surface shadow-[var(--tb-shadow-pop)]",
      )}
    >
      <TaskCardBody task={task} dueOpts={dueOpts} stage={stage} />
    </div>
  );
});

export const SortableTaskCard = memo(function SortableTaskCard({
  task,
  dueOpts,
  stage,
  onOpen,
  disabled,
  gone = false,
  tinted = false,
}: {
  task: Task;
  dueOpts: DueOptions;
  stage?: TaskStage | null;
  onOpen: (identifier: string) => void;
  disabled?: boolean;
  /** On its way out: it shows its check for a moment and can't be used any more. */
  gone?: boolean;
  /** It was just moved or added here. */
  tinted?: boolean;
}) {
  // Only the id travels with the drag; the board looks the task up when it needs it.
  const data = useMemo(() => ({ type: "card" as const, taskId: task.id }), [task.id]);
  const { multiUser } = useContext(CardContext);
  const keys = ariaKeysFor("board", multiUser);
  const assigneeLabel = task.assignee
    ? `, assigned to ${task.assignee.username}${task.assignee.disabled ? " (turned off)" : ""}`
    : multiUser
      ? ", unassigned"
      : "";
  const { attributes, listeners, setNodeRef, transform, transition, isDragging, active } = useSortable({
    id: `${CARD_PREFIX}${task.id}`,
    data,
    disabled: disabled || gone,
  });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" && !active) {
      event.preventDefault();
      onOpen(task.identifier);
      return;
    }
    listeners?.onKeyDown?.(event);
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: a <button> can't hold the card's block layout
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      role="button"
      tabIndex={0}
      onKeyDown={onKeyDown}
      onClick={() => onOpen(task.identifier)}
      aria-roledescription="Draggable task"
      aria-label={`${task.identifier} ${task.title ?? "Untitled task"}${assigneeLabel}`}
      data-task-id={task.id}
      data-ghost={gone ? task.id : undefined}
      inert={gone}
      aria-keyshortcuts={keys}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        cardBase,
        isDragging
          ? "border-dashed border-accent/60 bg-accent-soft/45 opacity-100"
          : cn(
              "cursor-pointer touch-manipulation select-none border-border bg-surface transition-[background-color,border-color,transform] duration-150 ease-out hover:border-border-strong hover:bg-surface-hover active:scale-[0.99]",
              "focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30",
              // While it waits to leave, its check should be plain to see.
              task.status === "done" && !gone && "opacity-60 hover:opacity-90",
              tinted && "tb-row-settled",
            ),
      )}
    >
      <div className={isDragging ? "opacity-0" : undefined}>
        <TaskCardBody task={task} dueOpts={dueOpts} stage={stage} />
      </div>
    </div>
  );
});
