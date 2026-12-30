import { Plus, X } from "lucide-react";
import { cn } from "../../lib/cn";
import { formatDue } from "../../lib/date";
import { Kbd } from "../../ui";
import type { QuickAdd } from "./useQuickAdd";

const PRIORITY_LABELS = { high: "High", normal: "Normal", low: "Low" } as const;

function recurrenceLabel(rule: string): string {
  if (rule === "weekdays") return "Repeats on weekdays";
  return `Repeats ${rule}`;
}

/** The adds that failed in this field, each with its text and ways to get it back. */
function FailedAdds({ quick }: { quick: QuickAdd }) {
  const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();
  const link = "cursor-pointer rounded-[var(--radius-sm)] px-1 py-0.5 text-ink hover:bg-surface-hover";
  return (
    <ul aria-label="Not added" className="w-full space-y-0.5">
      {quick.failedAdds.map((add) => (
        <li key={add.id} title={add.message} className="flex min-w-0 items-center gap-1">
          <span className="min-w-0">
            <span className="block truncate">
              <span className="text-danger">Not added:</span> {add.text}
            </span>
            {add.existing && <span className="block">{add.message}</span>}
          </span>
          <button
            type="button"
            onMouseDown={keepFocus}
            onClick={() => (add.existing ? quick.openTask(add.existing) : quick.retryAdd(add))}
            className={cn("ml-auto shrink-0 font-medium", link)}
          >
            {add.existing ? `Open ${add.existing}` : "Retry"}
          </button>
          {!quick.text && (
            <button type="button" onMouseDown={keepFocus} onClick={() => quick.editAdd(add)} className={link}>
              Edit
            </button>
          )}
          <button
            type="button"
            aria-label={`Discard ${add.text}`}
            onMouseDown={keepFocus}
            onClick={() => quick.dropAdd(add)}
            className={link}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}

type Part = { key: string; text: string; tone?: string };

const Dot = () => <span className="px-1.5 text-ink-muted">·</span>;

const Parts = ({ parts }: { parts: readonly Part[] }) =>
  parts.map((part, i) => (
    <span key={part.key}>
      {i > 0 && <Dot />}
      <span className={part.tone}>{part.text}</span>
    </span>
  ));

/** Turns the date back into words of the title. */
function KeepPlainButton({ quick, className }: { quick: QuickAdd; className?: string | false }) {
  const label = `Keep “${quick.dueText}” in the title`;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        // Pressed with the keyboard it has the focus, and is gone after this.
        if (document.activeElement === event.currentTarget) {
          event.currentTarget.closest("div:has(input)")?.querySelector("input")?.focus();
        }
        quick.keepDatePlain();
      }}
      className={cn(
        // It reaches over its line, which so stays as high as without it.
        "ml-0.5 inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] align-middle text-ink-muted hover:bg-surface-hover hover:text-ink pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]",
        className,
      )}
    >
      <X
        className="h-3 w-3 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
        aria-hidden="true"
      />
    </button>
  );
}

/** Under a quick-add field: why nothing was added, what the typed tokens will set, label and board hints, and failed adds. */
export function QuickAddSummary({
  quick,
  oneLine = false,
  className,
}: {
  quick: QuickAdd;
  /**
   * Takes one line however much there is, so nothing below moves while typing. The date and its button stay in
   * sight, and the rest scrolls sideways.
   */
  oneLine?: boolean;
  className?: string;
}) {
  const { parsed, tz, timeFormat, board, defaultDue, unknownLabel, problem } = quick;
  const ignoredBoard = parsed.boardIgnored ? parsed.tokens.find((t) => t.kind === "board") : undefined;
  const parts: Part[] = [];
  const due = parsed.due ?? defaultDue;
  if (due) parts.push({ key: "due", text: formatDue(due, { tz, timeFormat })?.replace(", ", " ") ?? "" });
  if (parsed.recurrence) parts.push({ key: "recurrence", text: recurrenceLabel(parsed.recurrence) });
  // Said once as it changes. What the field starts with by itself is no news.
  const news = quick.dueText
    ? `Due ${parts.map(({ text }) => text).join(", ")}`
    : quick.plainText && `“${quick.plainText}” stays in the title`;
  // What was typed as the date, with the button that takes it back.
  const typedDue = quick.dueText ? parts.splice(0) : [];
  if (parsed.priority) {
    parts.push({
      key: "priority",
      text: PRIORITY_LABELS[parsed.priority],
      ...(parsed.priority === "high" ? { tone: "text-danger" } : {}),
    });
  }
  for (const name of parsed.labelNames) parts.push({ key: `label-${name}`, text: `#${name}` });
  if (parsed.boardId && board) parts.push({ key: "board", text: board.name });
  if (parsed.assigneeName) {
    parts.push({
      key: "assignee",
      text: parsed.assigneeName === "you" ? "Assigned to you" : `Assigned to ${parsed.assigneeName}`,
    });
  }

  const hasFailed = quick.failedAdds.length > 0;
  const status = (
    <span role="status" className="sr-only">
      {news}
    </span>
  );
  if (typedDue.length + parts.length === 0 && !unknownLabel && !ignoredBoard && !hasFailed && !problem)
    return status;

  return (
    <div
      className={cn(
        "tb-fade-in flex min-w-0 items-center gap-x-2 gap-y-1 text-xs text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)]",
        oneLine
          ? cn(
              "whitespace-nowrap",
              typedDue.length === 0 && "overflow-x-auto [scrollbar-width:none] *:shrink-0",
            )
          : "flex-wrap",
        className,
      )}
    >
      {status}
      {problem && (
        <p role="alert" className="w-full text-danger">
          {problem}
        </p>
      )}
      {typedDue.length > 0 && (
        <span className="flex min-w-0 items-center">
          <span className="min-w-0 truncate">
            <Parts parts={typedDue} />
          </span>
          <KeepPlainButton quick={quick} className={!oneLine && "pointer-coarse:-my-3"} />
        </span>
      )}
      {parts.length > 0 && (
        <span className={cn("min-w-0", oneLine && "shrink-[9999] overflow-x-auto [scrollbar-width:none]")}>
          {typedDue.length > 0 && <Dot />}
          <Parts parts={parts} />
        </span>
      )}
      {unknownLabel && (
        <button
          type="button"
          tabIndex={-1}
          onMouseDown={(event) => event.preventDefault()}
          onClick={quick.createUnknownLabel}
          disabled={quick.creatingLabel}
          className="inline-flex cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] px-1 py-0.5 text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>
            Create label <span className="text-ink">#{unknownLabel.name}</span>
          </span>
          <Kbd variant="plain" className="ml-0.5 pointer-coarse:hidden">
            Tab
          </Kbd>
        </button>
      )}
      {hasFailed && <FailedAdds quick={quick} />}
      {ignoredBoard && (
        <span className="text-ink-muted" title="Quick add in a column always uses that column's board">
          {ignoredBoard.text} ignored here
        </span>
      )}
    </div>
  );
}
