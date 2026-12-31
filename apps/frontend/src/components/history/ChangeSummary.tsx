import { Bot } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { cn } from "../../lib/cn";
import { Button } from "../../ui";
import { type Change, describeChange, type HistoryNames, joinFiles, type Phrase } from "../task-pane/history";
import { changedLines } from "../task-pane/notesText";
import { RestoreNotes } from "./RestoreNotes";

/** Who did it, at the start of a line: a robot for agents, a dot for the owner. */
export function ActorIcon({ agent }: { agent: boolean }) {
  return (
    <span className="flex h-5 w-3 shrink-0 items-center justify-center text-ink-muted pointer-coarse:h-6">
      {agent ? (
        <Bot className="h-3 w-3" aria-label="Agent" />
      ) : (
        <span aria-hidden="true" className="h-1 w-1 rounded-full bg-border-strong" />
      )}
    </span>
  );
}

/** With a word joiner, because a line may otherwise break between a button and the comma after it. */
const COMMA = "\u2060, ";
const MAX_CHANGES = 4;

export type OpenedParts = { changes?: boolean; notes?: boolean; comment?: boolean };

/**
 * One actor's changes as a sentence: "Claude changed Effort from 5 to 8 and edited the description". Long ones
 * end in "3 more", and edited notes open to the lines that changed. `aside` sits at the end of the line.
 */
export function ChangeSummary({
  name,
  changes: all,
  names,
  aside,
  opened = {},
  taskId,
  taskDeleted = false,
}: {
  name: ReactNode;
  changes: Change[];
  names: HistoryNames;
  aside?: ReactNode;
  /** Keeps what was opened for lists that unmount rows scrolled out of view. */
  opened?: OpenedParts;
  taskId?: string;
  taskDeleted?: boolean;
}) {
  const changes = useMemo(() => joinFiles(all), [all]);
  const [showAll, setShowAll] = useState(opened.changes ?? false);
  const [showNotes, setShowNotes] = useState(opened.notes ?? false);
  opened.changes = showAll;
  opened.notes = showNotes;
  const shown = showAll || changes.length <= MAX_CHANGES + 1 ? changes : changes.slice(0, MAX_CHANGES);
  const hidden = changes.length - shown.length;
  const notes = shown.find((change) => change.key === "notes");
  const last = shown.length - 1;

  return (
    <div className="min-w-0 flex-1">
      <div className="flex gap-3">
        <p className="min-w-0 flex-1 break-words">
          {name}{" "}
          {shown.map((change, index) => (
            <span key={change.key}>
              {index > 0 && (index === last && hidden === 0 ? " and " : COMMA)}
              {change === notes ? (
                <button
                  type="button"
                  aria-expanded={showNotes}
                  title={showNotes ? "Hide what changed" : "Show what changed"}
                  onClick={() => setShowNotes((current) => !current)}
                  className="cursor-pointer rounded-[var(--radius-sm)] text-ink underline decoration-border-strong decoration-dotted underline-offset-[3px] hover:decoration-ink-muted"
                >
                  <Sentence phrase={describeChange(change, names)} />
                </button>
              ) : (
                <Sentence phrase={describeChange(change, names)} />
              )}
            </span>
          ))}
          {hidden > 0 && (
            <>
              {" and "}
              <button
                type="button"
                onClick={() => setShowAll(true)}
                className="cursor-pointer rounded-[var(--radius-sm)] text-ink hover:underline"
              >
                {hidden} more
              </button>
            </>
          )}
        </p>
        {aside}
      </div>
      {showNotes && notes && (
        <NotesDiff from={notes.from} to={notes.to} taskId={taskId} taskDeleted={taskDeleted} />
      )}
    </div>
  );
}

export function Sentence({ phrase }: { phrase: Phrase }) {
  return phrase.map((part, index) =>
    typeof part === "string" ? (
      part
    ) : (
      <span
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of a sentence have no identity
        key={index}
        className={cn("text-ink", /^[A-Z][A-Z0-9]{1,4}-\d+$/.test(part.strong) && "whitespace-nowrap")}
      >
        {part.strong}
      </span>
    ),
  );
}

const DIFF_LINES = 12;
const HOME_LINES = 6;

export function NotesDiff({
  from,
  to,
  taskId,
  taskDeleted = false,
  variant = "history",
}: {
  from: unknown;
  to: unknown;
  taskId?: string;
  taskDeleted?: boolean;
  /** Home's review has its own compact look. */
  variant?: "history" | "home";
}) {
  const [showAll, setShowAll] = useState(false);
  const lines = useMemo(() => changedLines(String(from ?? ""), String(to ?? "")), [from, to]);
  const limit = variant === "home" ? HOME_LINES : DIFF_LINES;
  const shown = showAll ? lines : lines.slice(0, limit);
  const rest = lines.length - shown.length;
  const home = variant === "home";
  return (
    <div className={home ? "my-1 space-y-0.5 text-xs" : "tb-fade-in mt-1 mb-1 space-y-0.5"}>
      {!home && lines.length === 0 && <p className="text-ink-muted">Only blank lines changed.</p>}
      {shown.map(({ kind, text }, index) =>
        home ? (
          <p
            // biome-ignore lint/suspicious/noArrayIndexKey: lines repeat, and the list never changes
            key={index}
            className={cn(
              "flex gap-1.5 rounded-[var(--radius-sm)] px-1.5 py-1",
              kind === "added" ? "bg-success-soft text-ink" : "bg-danger-soft text-ink-secondary",
            )}
          >
            <span aria-hidden="true" className={kind === "added" ? "text-success" : "text-danger"}>
              {kind === "added" ? "+" : "−"}
            </span>
            <span className="sr-only">{kind === "added" ? "Added: " : "Removed: "}</span>
            <span className={cn("min-w-0 whitespace-pre-wrap break-words", !showAll && "line-clamp-3")}>
              {text}
            </span>
          </p>
        ) : (
          <p
            // biome-ignore lint/suspicious/noArrayIndexKey: lines repeat, and the list never changes
            key={index}
            className={cn(
              "whitespace-pre-wrap break-words rounded-[var(--radius-sm)] px-1.5 py-0.5 leading-4",
              kind === "added" ? "bg-success-soft text-ink" : "bg-danger-soft text-ink-secondary",
            )}
          >
            <span className="sr-only">{kind === "added" ? "Added: " : "Removed: "}</span>
            {text}
          </p>
        ),
      )}
      {rest > 0 &&
        (home ? (
          <button
            type="button"
            onClick={() => setShowAll(true)}
            className="cursor-pointer rounded-[var(--radius-sm)] px-1.5 text-ink-muted hover:text-ink"
          >
            {rest} more changed {rest === 1 ? "line" : "lines"}
          </button>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setShowAll(true)} className="-ml-2">
            Show {rest} more lines
          </Button>
        ))}
      {taskId && <RestoreNotes taskId={taskId} taskDeleted={taskDeleted} from={from} to={to} />}
    </div>
  );
}
