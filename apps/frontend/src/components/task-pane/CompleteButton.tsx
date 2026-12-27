import type { Task } from "@taskboard/client";
import type { ComponentPropsWithRef } from "react";
import { cn } from "../../lib/cn";
import { Skeleton } from "../../ui";
import { CompleteFill, StageIcon, type TaskStage } from "../StageIcon";

const TOUCH_ICON = "pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]";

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
  disabled,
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
  return (
    <button
      {...props}
      type="button"
      disabled={disabled}
      aria-label={`${done ? "Reopen" : "Complete"} ${task.identifier}${stage ? `, stage ${stage.name}` : ""}`}
      aria-pressed={done}
      onClick={(event) => {
        onToggle();
        onClick?.(event);
      }}
      className={cn(
        "tb-hit-40 group/stage relative isolate inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none transition-transform duration-100 focus-visible:ring-2 focus-visible:ring-accent/30 active:scale-90 disabled:pointer-events-none disabled:opacity-50 pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]",
        className,
      )}
    >
      {stageLoading ? (
        <Skeleton className={cn("h-4 w-4 rounded-full", TOUCH_ICON)} />
      ) : (
        <>
          {/* Stays under the done check so completing while hovered doesn't blink. */}
          {!disabled && <CompleteFill className={cn(done ? "z-0" : "z-10", TOUCH_ICON)} />}
          <StageIcon
            index={stage?.index ?? 0}
            count={stage?.count ?? 0}
            color={stage?.color}
            empty={!stage}
            done={done}
            className={cn("relative", done ? "tb-check-pop z-10" : "z-0", TOUCH_ICON)}
          />
        </>
      )}
    </button>
  );
}
