import type { Task } from "@taskboard/client";
import { ArrowUp } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { onAccountChange, onSignOut } from "../../api/client";
import { useBoards, useMe, useMultiUser, useStages } from "../../api/hooks";
import { cn } from "../../lib/cn";
import { useContainerBelow, useIsMobile } from "../../lib/useMediaQuery";
import { useOpenTask } from "../../lib/useOpenTask";
import { useScope } from "../../lib/workspace";
import { Button, Select } from "../../ui";
import { HighlightedInput } from "./HighlightedInput";
import { QuickAddHelp } from "./QuickAddHelp";
import { QuickAddSummary } from "./QuickAddSummary";
import { useQuickAdd } from "./useQuickAdd";

const RECEIPT_MS = 4000;

/** The board picked last in each workspace, until the page is closed. */
const lastBoards = new Map<string, string>();
onAccountChange(() => lastBoards.clear());
onSignOut(() => lastBoards.clear());

/**
 * The Home page's always-visible quick add, with a board picker for tasks that name no board. The line
 * under it has its own space: it explains what is typed, then says where the task went.
 */
export function HomeQuickAdd({ onCreated }: { onCreated?: (task: Task) => void }) {
  const { data: boards = [] } = useBoards();
  const multiUser = useMultiUser();
  const { key: scope } = useScope();
  const lastBoardId = lastBoards.get(scope);
  const [labelsActive, setLabelsActive] = useState(false);
  const [focused, setFocused] = useState(false);
  const [receipt, setReceipt] = useState<Task | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const isMobile = useIsMobile();
  // The width at which Home's own rows stack.
  const narrow = useContainerBelow(rootRef, 28);
  const hasPickerBelow = narrow && boards.length > 1;
  const quick = useQuickAdd({
    place: "home",
    defaultBoardId: boards.some((b) => b.id === lastBoardId) ? lastBoardId : undefined,
    labelsEnabled: labelsActive,
    showAllFailedAdds: true,
    quiet: true,
    onCreated: (task) => {
      setReceipt(task);
      onCreated?.(task);
    },
  });
  const typing = quick.text.length > 0;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    quick.submit();
    inputRef.current?.focus();
  };

  // What went wrong needs the whole width, below the picker.
  const isTall = quick.problem !== null || quick.failedAdds.length > 0;

  const timeExample = quick.timeFormat === "24h" ? "17:00" : "5pm";

  const boardPicker = (
    <Select
      aria-label="Board for new task"
      value={quick.board?.id ?? ""}
      onValueChange={(id) => {
        lastBoards.set(scope, id);
        quick.pick({ boardId: id });
      }}
      disabled={Boolean(quick.parsed.boardId)}
      options={boards.map((b) => ({ value: b.id, label: b.name }))}
      className="h-7 gap-1.5 border-transparent bg-transparent px-2 text-xs text-ink-secondary hover:border-transparent hover:bg-surface-hover hover:text-ink disabled:opacity-100 dark:bg-transparent dark:hover:bg-surface-hover [&>span:first-child]:truncate"
    />
  );

  return (
    <div ref={rootRef}>
      <form
        onSubmit={handleSubmit}
        className="flex min-h-9 items-center gap-1 rounded-[var(--radius-lg)] border border-border-strong bg-surface pr-1 pl-1 transition-colors duration-100 focus-within:border-accent pointer-coarse:min-h-[var(--tb-control-h)] pointer-coarse:pr-0 pointer-coarse:pl-0"
      >
        <HighlightedInput
          ref={inputRef}
          aria-label="Quick add task"
          placeholder={
            isMobile
              ? "Add a task, e.g. “Pay rent fri”"
              : `Add a task, for example “Pay rent tomorrow ${timeExample} !high”`
          }
          value={quick.text}
          onValueChange={(next, isNew) => {
            if (!labelsActive && next.length > 0) setLabelsActive(true);
            quick.setText(next, isNew);
          }}
          onFocus={() => {
            setLabelsActive(true);
            setFocused(true);
          }}
          onBlur={() => setFocused(false)}
          onKeyDown={(event) => {
            quick.onKeyDown(event);
            if (event.key === "Escape") {
              quick.setText("");
              event.currentTarget.blur();
            }
          }}
          tokens={quick.parsed.tokens}
          unknownLabels={quick.parsed.unknownLabels}
          textClassName="h-8 px-2 text-sm pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-input)]"
          enterKeyHint="done"
          maxLength={500}
        />
        {(focused || typing) && <QuickAddHelp place="home" className="pointer-coarse:hidden" />}
        {!narrow && boards.length > 0 && <div className="max-w-44 shrink-0">{boardPicker}</div>}
        <span className="hidden shrink-0 pointer-coarse:inline-flex">
          <Button
            type="submit"
            variant={quick.parsed.title ? "primary" : "ghost"}
            iconOnly
            aria-label="Add task"
            disabled={!quick.parsed.title}
            className="pointer-coarse:rounded-l-none"
          >
            <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </span>
      </form>
      <div
        className={cn(
          "flex min-h-7 items-center gap-x-2 pt-1 text-xs leading-6 text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]",
          hasPickerBelow ? "pointer-coarse:min-h-[var(--tb-control-h)] pointer-coarse:pt-0" : "px-3",
          isTall && "flex-wrap",
        )}
      >
        {/* Its name gives way first: what was typed can be read nowhere else. */}
        {hasPickerBelow && <div className="max-w-1/2 min-w-24 shrink-[9999]">{boardPicker}</div>}
        <div
          className={cn(
            "flex min-w-0 items-start",
            hasPickerBelow ? (isTall ? "basis-full px-3" : "flex-auto") : "flex-1",
          )}
        >
          {typing || quick.failedAdds.length > 0 ? (
            <QuickAddSummary quick={quick} oneLine={hasPickerBelow && !isTall} className="leading-6" />
          ) : receipt ? (
            <Receipt key={receipt.id} task={receipt} onGone={() => setReceipt(null)} />
          ) : focused ? (
            <span className="tb-fade-in truncate">
              End with a date like fri {timeExample}. Also !high, #label, +board{multiUser && ", @person"}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Where the last task went. The next one replaces it, and it fades by itself. */
function Receipt({ task, onGone }: { task: Task; onGone: () => void }) {
  const { data: boards = [] } = useBoards();
  const { data: me } = useMe();
  const { data: stages = [] } = useStages(task.boardId);
  const { openTask } = useOpenTask();
  const [paused, setPaused] = useState(false);
  const [fading, setFading] = useState(false);
  const onGoneRef = useRef(onGone);
  onGoneRef.current = onGone;
  const board = boards.find((b) => b.id === task.boardId)?.name;
  const stage = stages.find((s) => s.id === task.stageId)?.name;
  const forPerson = task.assignee && task.assignee.id !== me?.user?.id ? task.assignee.username : null;

  useEffect(() => {
    if (paused) {
      setFading(false);
      return;
    }
    const fade = window.setTimeout(() => setFading(true), RECEIPT_MS);
    const gone = window.setTimeout(() => onGoneRef.current(), RECEIPT_MS + 200);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(gone);
    };
  }, [paused]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only keeps the line while it is being read
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className={cn("flex min-w-0 items-center gap-1 transition-opacity duration-200", fading && "opacity-0")}
    >
      <p role="status" className="tb-fade-in flex min-w-0 items-center whitespace-pre">
        <span>Added </span>
        <span className="truncate font-medium text-ink">{task.title ?? task.identifier}</span>
        {board && (
          <span className="shrink-0">
            {" "}
            to {board}
            {stage && <span className="@max-md/home:hidden">, {stage}</span>}
          </span>
        )}
        {forPerson && <span className="shrink-0"> for {forPerson}</span>}
      </p>
      <button
        type="button"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => openTask(task.identifier)}
        className="h-6 shrink-0 cursor-pointer rounded-[var(--radius-sm)] px-1.5 font-medium text-ink-secondary transition-colors duration-100 hover:bg-surface-hover hover:text-ink pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:px-2.5"
      >
        Open
      </button>
    </div>
  );
}
