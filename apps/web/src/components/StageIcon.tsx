import type { Task } from "@taskboard/client";
import { Check } from "lucide-react";
import { cn } from "../lib/cn";
import { stageFraction } from "../lib/stageFraction";

const PIE_RADIUS = 1.875;
const PIE_CIRCUMFERENCE = 2 * Math.PI * PIE_RADIUS;

export interface StageIconProps {
  /** Zero-based position of the stage in the board's ordered stages. */
  index: number;
  /** Number of live stages on the board. */
  count: number;
  /** Optional stage colour; otherwise colour follows the stage's position. */
  color?: string | null;
  /** The task shown with this stage is completed: a green check replaces the stage circle. */
  done?: boolean;
  /** A task without a stage (a subtask): a plain empty ring instead of a stage marker. */
  empty?: boolean;
  className?: string;
}

/** A 14px stage marker: dashed first ring, pie-filled middle stages, full last disc. */
export function StageIcon({ index, count, color, done = false, empty = false, className }: StageIconProps) {
  const first = !empty && !done && (count <= 1 || index <= 0);
  const full = done || (!empty && !first && index >= count - 1);
  const resolvedColor = done
    ? "var(--tb-success)"
    : color?.trim() || (first || empty ? "var(--tb-ink-muted)" : "var(--tb-warning)");
  const fraction = done ? 1 : stageFraction(index, count);

  return (
    <svg
      viewBox="0 0 14 14"
      aria-hidden="true"
      focusable="false"
      className={cn("h-3.5 w-3.5 shrink-0", className)}
    >
      {empty && !done && (
        <circle cx="7" cy="7" r="5.25" fill="none" stroke={resolvedColor} strokeWidth="1.5" />
      )}
      {first && (
        <circle
          cx="7"
          cy="7"
          r="5.25"
          fill="none"
          stroke={resolvedColor}
          strokeWidth="1.5"
          pathLength={100}
          strokeDasharray="6.25 6.25"
        />
      )}
      {!empty && !first && !full && (
        <circle cx="7" cy="7" r="5.25" fill="none" stroke={resolvedColor} strokeWidth="1.5" />
      )}
      {full && <circle cx="7" cy="7" r="6" fill={resolvedColor} />}
      {!empty && (
        <circle
          cx="7"
          cy="7"
          r={PIE_RADIUS}
          fill="none"
          stroke={resolvedColor}
          strokeWidth={PIE_RADIUS * 2}
          transform="rotate(-90 7 7)"
          className="transition-[stroke-dasharray] duration-[180ms] ease-out motion-reduce:transition-none"
          style={{ strokeDasharray: `${fraction * PIE_CIRCUMFERENCE} ${PIE_CIRCUMFERENCE}` }}
        />
      )}
      {/* Drawn after the pie, which is full here and would cover it. */}
      {done && (
        <path
          d="M4.3 7.2 6.2 9.1 9.8 4.8"
          fill="none"
          stroke="var(--tb-surface)"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

export type TaskStage = {
  index: number;
  count: number;
  color: string | null;
  name: string;
};

/**
 * The task's stage marker as its complete button: a 24px hit area that never opens the task or
 * starts a drag. Hover or focus shows a faint check inside; a click completes, a click again reopens.
 */
export function StageCompleteButton({
  task,
  stage,
  onToggle,
  className,
}: {
  task: Task;
  /** The task's stage; absent for subtasks and unstaged tasks. */
  stage?: TaskStage | null;
  onToggle: () => void;
  className?: string;
}) {
  const done = task.status === "done";
  const stageSuffix = stage ? `, stage ${stage.name}` : "";
  const label = done
    ? `Reopen ${task.identifier}${stageSuffix}`
    : `Complete ${task.identifier}${stageSuffix}`;
  const filled =
    Boolean(stage) && stage !== null && stage !== undefined && stage.count > 1 && stage.index > 0;
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={done}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      className={cn(
        "tb-hit-40 group/stage relative inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full outline-none transition-transform duration-100 focus-visible:ring-2 focus-visible:ring-accent/30 active:scale-90",
        className,
      )}
    >
      <StageIcon
        index={stage?.index ?? 0}
        count={stage?.count ?? 0}
        color={stage?.color}
        empty={!stage}
        done={done}
        className={done ? "tb-check-pop" : undefined}
      />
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
