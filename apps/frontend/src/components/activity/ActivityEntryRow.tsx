import type { ActivityFeedEntry } from "@taskboard/client";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cn } from "../../lib/cn";
import { formatDateTime, formatDueTime, type TimeFormat } from "../../lib/date";
import { ActorIcon, ChangeSummary, type OpenedParts } from "../history/ChangeSummary";
import { type EventComment, type HistoryNames, summarizeEvents } from "../task-pane/history";
import { MarkdownView } from "../task-pane/MarkdownView";

const EMPTY = () => undefined;

/** One entry: the task and the time, then who did what, then the first lines of a comment. */
export const ActivityEntryRow = memo(function ActivityEntryRow({
  entry,
  rowKey,
  isNew,
  isOpen,
  isTabStop,
  showBoard,
  tz,
  timeFormat,
  opened,
  onOpen,
  onFocusRow,
}: {
  entry: ActivityFeedEntry;
  rowKey: string;
  /** Changed by an agent since the last visit. */
  isNew: boolean;
  /** Chosen, with its task in the pane. */
  isOpen: boolean;
  isTabStop: boolean;
  showBoard: boolean;
  tz: string;
  timeFormat: TimeFormat;
  opened: OpenedParts;
  onOpen: (rowKey: string, identifier: string) => void;
  onFocusRow: (rowKey: string) => void;
}) {
  const { task, events } = entry;
  const { changes, comments } = useMemo(() => summarizeEvents(events), [events]);
  // The feed comes with names for every id, so nothing needs looking up.
  const names = useMemo<HistoryNames>(
    () => ({ stage: EMPTY, board: EMPTY, label: EMPTY, task: EMPTY, user: EMPTY, tz, timeFormat }),
    [tz, timeFormat],
  );
  const identifier = task.deleted ? null : task.identifier;
  const title = task.title?.trim() || "Untitled task";

  return (
    <div
      data-task-id={identifier ? task.id : undefined}
      className={cn(
        "relative rounded-[var(--radius-md)] py-2 pr-3 pl-5",
        identifier && "hover:bg-surface-hover",
        isOpen && "bg-surface-active hover:bg-surface-active",
        "has-[[data-activity-row]:focus-visible]:bg-surface-hover has-[[data-activity-row]:focus-visible]:shadow-[inset_2px_0_0_var(--tb-accent)]",
      )}
    >
      {isNew && (
        <span className="absolute top-[15px] left-1.5 h-1.5 w-1.5 rounded-full bg-accent">
          <span className="sr-only">New</span>
        </span>
      )}
      <div className="flex h-5 items-center gap-2 text-sm pointer-coarse:h-auto pointer-coarse:min-h-6 pointer-coarse:text-[length:var(--tb-text-body)]">
        <button
          type="button"
          data-activity-row={rowKey}
          tabIndex={isTabStop ? 0 : -1}
          aria-disabled={!identifier}
          onClick={() => identifier && onOpen(rowKey, identifier)}
          onFocus={() => onFocusRow(rowKey)}
          // The whole entry opens the task; what can be opened inside it lies above this.
          className={cn(
            "min-w-0 truncate text-left font-medium outline-none after:absolute after:inset-0",
            identifier ? "cursor-pointer text-ink" : "cursor-default text-ink-secondary",
          )}
        >
          {title}
        </button>
        {task.identifier && (
          <span className="shrink-0 text-2xs text-ink-muted tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]">
            {task.identifier}
          </span>
        )}
        {task.deleted && (
          <span className="shrink-0 text-2xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
            In the trash
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-3 pl-2 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
          {showBoard && task.boardName && (
            <span className="hidden max-w-40 truncate sm:block">{task.boardName}</span>
          )}
          <time
            dateTime={entry.at}
            title={formatDateTime(entry.at, tz, timeFormat)}
            className="min-w-14 shrink-0 text-right tabular-nums"
          >
            {formatDueTime(entry.at, tz, timeFormat)}
          </time>
        </span>
      </div>
      <div className="flex gap-1.5 text-xs leading-5 text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)] [&_button]:relative">
        <ActorIcon agent={entry.actorKind === "agent"} />
        <div className="min-w-0 flex-1">
          <ChangeSummary
            name={<span className="font-medium text-ink">{entry.actorName}</span>}
            changes={changes}
            names={names}
            opened={opened}
            taskId={task.id}
            taskDeleted={task.deleted}
          />
          {comments.length > 0 && <Comments comments={comments} taskId={task.id} opened={opened} />}
        </div>
      </div>
    </div>
  );
});

/** Comments, cut after three lines until opened. */
function Comments({
  comments,
  taskId,
  opened,
}: {
  comments: EventComment[];
  taskId: string;
  opened: OpenedParts;
}) {
  const [showAll, setShowAll] = useState(opened.comment ?? false);
  opened.comment = showAll;
  const textRef = useRef<HTMLDivElement>(null);
  const [isCut, setIsCut] = useState(false);

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el || showAll) return;
    const measure = () => setIsCut(el.scrollHeight > el.clientHeight + 4);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const child of el.children) observer.observe(child);
    return () => observer.disconnect();
  }, [showAll]);

  return (
    <div className="mt-1 border-l-2 border-border-strong/80 pl-2">
      <div ref={textRef} className={cn("overflow-hidden", showAll ? "space-y-2" : "max-h-15")}>
        {comments.map((comment) => (
          <MarkdownView
            key={comment.id}
            value={comment.body}
            sourceTaskId={taskId}
            className={cn(
              "relative w-fit max-w-full text-sm text-ink [&>:first-child]:mt-0! [&>:last-child]:mb-0!",
              // Cut text has no gaps, so the cut falls between two lines.
              showAll ? "[&_:is(p,ul,ol,pre,blockquote)]:my-1.5" : "[&_*]:my-0!",
            )}
          />
        ))}
      </div>
      {(isCut || showAll) && (
        <button
          type="button"
          aria-expanded={showAll}
          onClick={() => setShowAll((current) => !current)}
          className="h-6 cursor-pointer rounded-[var(--radius-sm)] text-xs text-ink-muted hover:text-ink pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:text-[length:var(--tb-text-secondary)]"
        >
          {showAll ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}
