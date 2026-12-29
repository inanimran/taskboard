import type { CalendarTask } from "@taskboard/client";
import { offSuffix } from "../../lib/assigning";
import { cn } from "../../lib/cn";
import { dueState, formatDueTime, formatDueTimeShort, type TimeFormat } from "../../lib/date";
import type { Entry } from "../../lib/settling";
import { ariaKeysFor } from "../../lib/taskKeys";
import { Avatar } from "../Avatar";
import { StageIcon, type TaskStage } from "../StageIcon";

export function CalendarTaskLine({
  task,
  tz,
  timeFormat = "auto",
  stage,
  fullTitle = false,
  heightClass,
  isDragging = false,
  multiUser = false,
  state,
  tinted = false,
  onOpen,
  onDragStart,
  onDragEnd,
}: {
  task: CalendarTask;
  tz: string;
  timeFormat?: TimeFormat;
  stage?: TaskStage | null;
  fullTitle?: boolean;
  heightClass?: string;
  isDragging?: boolean;
  multiUser?: boolean;
  /** On its way out or in, see `useSettling`. */
  state?: Entry<CalendarTask>["state"];
  tinted?: boolean;
  onOpen: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const keys = ariaKeysFor("calendar", multiUser);
  const isDone = task.status === "done";
  const overdue = !isDone && dueState(task.dueAt, { tz }) === "overdue";
  const draggable = !isDone;
  const timeText = task.at ? formatDueTime(task.at, tz, timeFormat) : null;
  const shortTimeText = task.at ? formatDueTimeShort(task.at, tz, timeFormat) : null;
  const assigneeLabel = task.assignee
    ? `, assigned to ${task.assignee.username}${offSuffix(task.assignee)}`
    : "";

  const line = (
    <button
      type="button"
      data-task-id={task.id}
      aria-keyshortcuts={keys}
      inert={state === "closing"}
      draggable={draggable}
      onDragStart={(event) => {
        if (!draggable) return;
        event.stopPropagation();
        event.dataTransfer.setData("text/plain", task.id);
        event.dataTransfer.effectAllowed = "move";
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
      title={`${task.identifier}: ${task.title ?? "Untitled task"}${timeText ? ` · ${timeText}` : ""}${assigneeLabel}`}
      className={cn(
        "flex w-full min-w-0 items-center gap-1.5 rounded-[var(--radius-sm)] px-1 text-left text-sm text-ink outline-none transition-colors duration-100 pointer-coarse:gap-2 pointer-coarse:px-2 pointer-coarse:text-[length:var(--tb-text-body)]",
        "cursor-pointer hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent",
        fullTitle ? "min-h-5 items-start py-1" : "h-full",
        tinted && "tb-row-settled",
        draggable && "cursor-grab active:cursor-grabbing",
        isDragging && "opacity-40",
        isDone && "text-ink-muted line-through",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "flex h-3 w-3 shrink-0 items-center justify-center [&>svg]:h-3 [&>svg]:w-3",
          fullTitle && "mt-1",
        )}
      >
        <StageIcon
          index={stage?.index ?? 0}
          count={stage?.count ?? 0}
          color={stage?.color}
          empty={!stage}
          done={isDone}
        />
      </span>
      {shortTimeText && (
        <span
          className={cn(
            "shrink-0 text-2xs leading-5 tabular-nums text-ink-muted",
            !fullTitle && "hidden @min-[150px]:inline",
          )}
        >
          {shortTimeText}
        </span>
      )}
      <span className={cn("min-w-0 flex-1", fullTitle ? "whitespace-normal break-words" : "truncate")}>
        {task.title ?? task.identifier}
      </span>
      {multiUser && task.assignee && (
        <span className={cn("inline-flex shrink-0 items-center", !fullTitle && "@max-[120px]:hidden")}>
          <Avatar
            user={task.assignee}
            size="sm"
            label={`Assigned to ${task.assignee.username}${offSuffix(task.assignee)}`}
          />
        </span>
      )}
      {overdue && <span title="Overdue" className="h-1.5 w-1.5 shrink-0 rounded-full bg-danger" />}
    </button>
  );
  // A click on a line that is leaving stays here, instead of adding a task to the day behind it.
  return (
    <div
      data-calendar-task={task.identifier}
      className={cn(
        !fullTitle && cn("tb-row overflow-hidden", heightClass ?? "h-5"),
        state === "closing" && "tb-row-leaving",
        state === "opening" && "tb-row-arriving",
      )}
    >
      {line}
    </div>
  );
}
