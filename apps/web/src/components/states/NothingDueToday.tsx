import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

export interface NextDatedTask {
  identifier: string;
  title: string;
  /** Already formatted due date for this task. */
  dueLabel: string;
  onOpen: () => void;
}

export interface NothingDueTodayProps {
  /** Today's day ring; an empty 16px slot is kept when it is not available yet. */
  ring?: ReactNode;
  /** The next task with a date after today, shown under the line. */
  nextTask?: NextDatedTask | null;
  className?: string;
}

/** The quiet empty state for Today when nothing is due; replaces the old green banner. */
export function NothingDueToday({ ring, nextTask, className }: NothingDueTodayProps) {
  return (
    <div className={cn("flex items-start gap-3", className)}>
      <span aria-hidden="true" className="flex h-5 w-4 shrink-0 items-center justify-center">
        {ring}
      </span>
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm text-ink">Nothing due today.</p>
        {nextTask && (
          <button
            type="button"
            onClick={nextTask.onOpen}
            className="flex max-w-full items-center gap-1.5 rounded-[var(--radius-sm)] text-left text-xs text-ink-secondary hover:text-ink cursor-pointer"
          >
            <span className="shrink-0 tabular-nums">{nextTask.identifier}</span>
            <span className="min-w-0 truncate">{nextTask.title}</span>
            <span className="shrink-0 text-ink-muted">· {nextTask.dueLabel}</span>
          </button>
        )}
      </div>
    </div>
  );
}
