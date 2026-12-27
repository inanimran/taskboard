import type { Task } from "@taskboard/client";
import { Check } from "lucide-react";
import type { ComponentPropsWithRef } from "react";
import { cn } from "../../lib/cn";
import { Skeleton } from "../../ui";
import { StageIcon, type TaskStage } from "../StageIcon";

/**
 * A task's circle as its complete button. The one on cards keeps every key to itself; here Escape and the
 * pane's shortcuts have to go on working after a click, and so do the task keys on Home. Other props go to
 * the button, so it can be what a tooltip belongs to.
 */
export function CompleteButton({
  task,
  stage,
  stageLoading = false,
  onToggle,
  onClick,
  className,
  ...props
}: Omit<ComponentPropsWithRef<"button">, "onToggle"> & {
  task: Pick<Task, "identifier" | "status">;
  /** Absent for subtasks and unstaged tasks, which get a plain ring. */
  stage?: TaskStage | null;
  /** The task has a stage, but the board's stages have not arrived yet. */
  stageLoading?: boolean;
  onToggle: () => void;
}) {
  const done = task.status === "done";
  const filled = Boolean(stage && stage.count > 1 && stage.index > 0);
  return (
    <button
      {...props}
      type="button"
      aria-label={`${done ? "Reopen" : "Complete"} ${task.identifier}${stage ? `, stage ${stage.name}` : ""}`}
      aria-pressed={done}
      onClick={(event) => {
        onToggle();
        onClick?.(event);
      }}
      className={cn(
        "tb-hit-40 group/stage relative inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none transition-transform duration-100 focus-visible:ring-2 focus-visible:ring-accent/30 active:scale-90 disabled:pointer-events-none disabled:opacity-50 pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]",
        className,
      )}
    >
      {stageLoading ? (
        <Skeleton className="h-3.5 w-3.5 rounded-full pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]" />
      ) : (
        <StageIcon
          index={stage?.index ?? 0}
          count={stage?.count ?? 0}
          color={stage?.color}
          empty={!stage}
          done={done}
          className={cn(
            done && "tb-check-pop",
            "pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]",
          )}
        />
      )}
      {!done && (
        <Check
          aria-hidden="true"
          strokeWidth={2.5}
          className={cn(
            "pointer-events-none absolute h-2 w-2 opacity-0 transition-opacity duration-100 group-hover/stage:opacity-70 group-focus-visible/stage:opacity-70",
            filled ? "text-surface" : "text-ink-muted",
          )}
        />
      )}
    </button>
  );
}
