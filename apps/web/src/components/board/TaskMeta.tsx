import type { Task } from "@taskboard/client";
import { Bot, CalendarDays, CircleQuestionMark, Repeat } from "lucide-react";
import type { HTMLAttributes, MouseEvent, Ref } from "react";
import { cn } from "../../lib/cn";
import { type DueOptions, dueState, formatDue } from "../../lib/date";
import { PILL_CLASS } from "../../ui/Badge";

/** Ten label and stage colours, mid-tone so they read on both the light and the dark surface. */
export const PALETTE: ReadonlyArray<{ name: string; value: string }> = [
  { name: "Gray", value: "#7c8594" },
  { name: "Red", value: "#d9534f" },
  { name: "Orange", value: "#e07b39" },
  { name: "Amber", value: "#c99712" },
  { name: "Green", value: "#3e9e5f" },
  { name: "Teal", value: "#16998f" },
  { name: "Blue", value: "#3b82d6" },
  { name: "Indigo", value: "#5d63e0" },
  { name: "Violet", value: "#9159d0" },
  { name: "Pink", value: "#d2508f" },
];

/** The next palette colour for a new option, skipping colours existing options already use. */
export function nextOptionColor(options: ReadonlyArray<{ color?: string | null }>): string {
  const used = new Set(
    options
      .map((option) => option.color?.trim().toLowerCase())
      .filter((color): color is string => Boolean(color)),
  );
  for (let offset = 1; offset <= PALETTE.length; offset += 1) {
    const color = PALETTE[offset % PALETTE.length];
    if (color && !used.has(color.value.toLowerCase())) return color.value;
  }
  return PALETTE[0]?.value ?? "#7c8594";
}

export function ColorSwatches({
  value,
  onChange,
  allowNone = false,
}: {
  value: string | null;
  onChange: (color: string | null) => void;
  allowNone?: boolean;
}) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0 pointer-coarse:gap-2">
      <legend className="sr-only">Color</legend>
      {allowNone && (
        <button
          type="button"
          aria-pressed={value === null}
          aria-label="No color"
          onClick={() => onChange(null)}
          className={cn(
            "h-5 w-5 cursor-pointer rounded-full border border-border-strong bg-[linear-gradient(135deg,transparent_45%,var(--tb-border-strong)_45%,var(--tb-border-strong)_55%,transparent_55%)] pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]",
            value === null && "ring-2 ring-accent ring-offset-1 ring-offset-surface",
          )}
        />
      )}
      {PALETTE.map((color) => (
        <button
          key={color.value}
          type="button"
          aria-pressed={value?.toLowerCase() === color.value}
          aria-label={color.name}
          title={color.name}
          onClick={() => onChange(color.value)}
          className={cn(
            "h-5 w-5 cursor-pointer rounded-full pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]",
            value?.toLowerCase() === color.value && "ring-2 ring-accent ring-offset-1 ring-offset-surface",
          )}
          style={{ backgroundColor: color.value }}
        />
      ))}
    </fieldset>
  );
}

const PRIORITY_META = {
  high: { label: "High priority", className: "text-danger" },
  normal: { label: "Normal priority", className: "text-accent" },
  low: { label: "Low priority", className: "text-ink-secondary" },
} as const;

/** High is a solid badge with an exclamation mark; normal and low fill two bars and one of three. */
export function PriorityIcon({ priority, className }: { priority: Task["priority"]; className?: string }) {
  if (priority === "none") return null;
  const meta = PRIORITY_META[priority];
  return (
    <span title={meta.label} className={cn("relative inline-flex shrink-0", meta.className, className)}>
      <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="currentColor" aria-hidden="true">
        {priority === "high" ? (
          <path
            fillRule="evenodd"
            d="M4 1h8a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H4a3 3 0 0 1-3-3V4a3 3 0 0 1 3-3Zm3 3v4.75h2V4H7Zm0 6.25v2h2v-2H7Z"
          />
        ) : (
          <>
            <rect x="1" y="10" width="3.75" height="5" rx="1" />
            <rect x="6.125" y="6" width="3.75" height="9" rx="1" opacity={priority === "low" ? 0.28 : 1} />
            <rect x="11.25" y="2" width="3.75" height="13" rx="1" opacity={0.28} />
          </>
        )}
      </svg>
      <span className="sr-only">{meta.label}</span>
    </span>
  );
}

type PillTone = "neutral" | "danger" | "accent" | "warning";

const PILL_TONES: Record<PillTone, string> = {
  neutral: "border-border bg-surface-subtle text-ink-secondary",
  danger: "border-transparent bg-danger-soft font-medium text-danger",
  accent: "border-transparent bg-accent-soft font-medium text-accent",
  warning: "border-transparent bg-warning-soft font-medium text-warning",
};

function MetaPill({
  tone = "neutral",
  className,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { ref?: Ref<HTMLSpanElement>; tone?: PillTone }) {
  return <span className={cn(PILL_CLASS, PILL_TONES[tone], className)} {...props} />;
}

export function DueChip({
  task,
  dueOpts,
  className,
}: {
  task: Task;
  dueOpts: DueOptions;
  className?: string;
}) {
  const label = formatDue(task.dueAt, dueOpts);
  if (!label) return null;
  const state = task.status === "done" ? "none" : dueState(task.dueAt, dueOpts);
  const tone: PillTone = state === "overdue" ? "danger" : state === "today" ? "accent" : "neutral";
  return (
    <MetaPill tone={tone} className={cn("shrink-0 tabular-nums", className)}>
      <CalendarDays className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>
        {state === "overdue" && <span className="sr-only">Overdue, due </span>}
        {state !== "overdue" && <span className="sr-only">Due </span>}
        {label}
      </span>
    </MetaPill>
  );
}

function LabelDot({ color }: { color: string | null }) {
  return (
    <span
      aria-hidden="true"
      className="h-1.5 w-1.5 shrink-0 rounded-full bg-ink-muted"
      style={color ? { backgroundColor: color } : undefined}
    />
  );
}

const MAX_DOTS = 5;

/**
 * A card's labels: up to `max` with their names and "+N" for the rest, which never wraps to a line
 * of its own. With `max` 0 they fold into one pill of colour dots, for cards that say a lot already.
 */
export function LabelDots({ labels, max = 3 }: { labels: Task["labels"]; max?: number }) {
  if (!labels.length) return null;
  if (max === 0 && labels.length > 1) {
    const names = labels.map((label) => label.name).join(", ");
    return (
      <MetaPill title={names} className="shrink-0">
        {labels.slice(0, MAX_DOTS).map((label) => (
          <LabelDot key={label.id} color={label.color} />
        ))}
        <span className="sr-only">Labels {names}</span>
      </MetaPill>
    );
  }
  const shown = labels.slice(0, Math.max(1, max));
  const hidden = labels.slice(shown.length);
  return shown.map((label, index) => {
    const pill = (
      <MetaPill key={label.id} className="min-w-0 max-w-[7.5rem] overflow-hidden">
        <LabelDot color={label.color} />
        <span className="truncate">{label.name}</span>
      </MetaPill>
    );
    if (index < shown.length - 1 || hidden.length === 0) return pill;
    return (
      <span key={label.id} className="inline-flex min-w-0 items-center gap-1.5">
        {pill}
        <span
          title={hidden.map((item) => item.name).join(", ")}
          className="shrink-0 text-2xs tabular-nums text-ink-muted"
        >
          +{hidden.length}
        </span>
      </span>
    );
  });
}

const RING_RADIUS = 4.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** A small thin progress ring that fills around; deliberately unlike the stage circle's pie/disc. */
export function SubtaskRing({ progress, className }: { progress: Task["progress"]; className?: string }) {
  const fraction = progress.total > 0 ? Math.min(1, Math.max(0, progress.done / progress.total)) : 0;
  const complete = progress.total > 0 && progress.done >= progress.total;
  return (
    <svg
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
      className={cn("h-3 w-3 shrink-0", complete ? "text-success" : "text-ink-muted", className)}
    >
      <circle
        cx="6"
        cy="6"
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.28"
        strokeWidth="1.25"
      />
      <circle
        cx="6"
        cy="6"
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        transform="rotate(-90 6 6)"
        opacity={fraction > 0 ? 1 : 0}
        className="transition-[stroke-dasharray] duration-[180ms] ease-out motion-reduce:transition-none"
        strokeDasharray={`${fraction * RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`}
      />
    </svg>
  );
}

export function SubtaskProgress({ progress }: { progress: Task["progress"] }) {
  if (!progress.total) return null;
  const complete = progress.done === progress.total;
  return (
    <MetaPill
      title={`${progress.done} of ${progress.total} subtasks done`}
      className={cn("shrink-0 tabular-nums", complete && "text-success")}
    >
      <SubtaskRing progress={progress} />
      <span>
        <span className="sr-only">Subtasks </span>
        {progress.done}/{progress.total}
      </span>
    </MetaPill>
  );
}

/** Inline ring and count after a List or Home title; a click opens or closes its nested subtasks. */
export function SubtaskProgressButton({
  progress,
  expanded,
  onToggle,
  identifier,
  className,
}: {
  progress: Task["progress"];
  expanded: boolean;
  onToggle: () => void;
  identifier: string;
  className?: string;
}) {
  if (!progress.total) return null;
  const complete = progress.done === progress.total;
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-label={`${expanded ? "Hide" : "Show"} subtasks of ${identifier}, ${progress.done} of ${progress.total} done`}
      title={`${progress.done} of ${progress.total} subtasks done`}
      onClick={(event: MouseEvent) => {
        event.stopPropagation();
        onToggle();
      }}
      onMouseDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      className={cn(
        "tb-hit-40 inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] px-0.5 text-2xs tabular-nums text-ink-muted outline-none transition-colors duration-100 hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/30 pointer-coarse:text-[length:var(--tb-text-secondary)]",
        complete && "text-success hover:text-success",
        className,
      )}
    >
      <SubtaskRing progress={progress} />
      <span>
        {progress.done}/{progress.total}
      </span>
    </button>
  );
}

/** Splits an actor label ("token:claude", "alex") into a kind and a display name. */
export function describeActor(actor: string): { agent: boolean; name: string } {
  if (actor.startsWith("token:")) return { agent: true, name: actor.slice("token:".length) };
  return { agent: false, name: actor };
}

/** A quiet robot left of the priority icon: an agent changed this task since the owner last looked. */
export function AgentChangedMark({ changed, className }: { changed?: boolean; className?: string }) {
  if (!changed) return null;
  return (
    <span
      title="Changed by an agent"
      className={cn("relative inline-flex shrink-0 text-ink-muted", className)}
    >
      {/* At 16px the robot is as tall as the 14px priority icon, so their tops and bottoms line up. */}
      <Bot className="-m-px h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
      <span className="sr-only">Changed by an agent</span>
    </span>
  );
}

/** An agent asked a question on this task and waits for the owner's answer. */
export function NeedsYouPill({ needsYou, compact = false }: { needsYou?: boolean; compact?: boolean }) {
  if (!needsYou) return null;
  return (
    <MetaPill tone="warning" title="An agent asked you a question" className="shrink-0">
      <CircleQuestionMark className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className={compact ? "max-sm:sr-only" : undefined}>Needs you</span>
    </MetaPill>
  );
}

export function RecurrenceIcon({ recurrence }: { recurrence: string | null }) {
  if (!recurrence) return null;
  return (
    <span title={`Repeats ${recurrence}`} className="relative inline-flex text-ink-muted">
      <Repeat className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="sr-only">Repeats {recurrence}</span>
    </span>
  );
}
