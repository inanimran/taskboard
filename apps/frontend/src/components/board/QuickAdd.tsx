import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { type RefObject, useCallback, useLayoutEffect, useRef, useState } from "react";
import { scopeOf } from "../../api/scope";
import { cn } from "../../lib/cn";
import { useFailedAdds } from "../quick-add/failedAdds";
import { HighlightedInput } from "../quick-add/HighlightedInput";
import { QuickAddHelp } from "../quick-add/QuickAddHelp";
import { QuickAddSummary } from "../quick-add/QuickAddSummary";
import { hasQuickAddText } from "../quick-add/quickAddField";
import { useQuickAdd } from "../quick-add/useQuickAdd";

export interface QuickAddProps {
  boardId: string;
  stageId: string;
  stageName: string;
  /** Position for the new task; the column passes one above its first card so it lands on top. */
  position?: number;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Escape was pressed: the field goes and focus returns to where it came from. */
  onCancel: () => void;
  /** Focus left the field while it was empty. */
  onLeaveEmpty: () => void;
  className?: string;
}

/**
 * Whether a stage's add field is open. The header plus, `C` and the line in an empty stage open it in
 * place; it stays while there is text in it, also after another page, or an add that failed and would
 * otherwise be out of sight.
 */
export function useQuickAddSlot(boardId: string, stageId: string | null) {
  const place = `${boardId}:${stageId ?? ""}`;
  const scope = scopeOf(useQueryClient());
  const [adding, setAdding] = useState(() => hasQuickAddText(scope, place));
  const hasFailed = useFailedAdds(place).length > 0;
  /** Only opening the field takes the focus, not coming back to one with text in it. */
  const wantsFocus = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const focusField = useCallback(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, []);
  const start = useCallback(() => {
    const active = document.activeElement;
    if (active !== inputRef.current) openerRef.current = active instanceof HTMLElement ? active : null;
    wantsFocus.current = true;
    setAdding(true);
    focusField();
  }, [focusField]);
  useLayoutEffect(() => {
    if (adding && wantsFocus.current) focusField();
    wantsFocus.current = false;
  }, [adding, focusField]);

  const cancel = useCallback(() => {
    setAdding(false);
    const opener = openerRef.current;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    else inputRef.current?.blur();
  }, []);
  const leaveEmpty = useCallback(() => setAdding(false), []);

  return { open: adding || hasFailed, start, cancel, leaveEmpty, inputRef };
}

/** The 24px plus in a stage header. `C` presses the first one on the page. */
export function QuickAddButton({ stageName, onClick }: { stageName: string; onClick: () => void }) {
  return (
    <button
      type="button"
      data-quick-add-open
      onClick={onClick}
      aria-label={`Add task to ${stageName}`}
      title="Add task"
      className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-md)] text-ink-muted hover:bg-surface-hover hover:text-ink pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]"
    >
      <Plus
        className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
        aria-hidden="true"
      />
    </button>
  );
}

/** What an empty stage shows instead of tasks. */
export function QuickAddLine({ onClick, className }: { onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-[var(--radius-md)] text-left text-sm text-ink-muted hover:bg-surface-hover hover:text-ink pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:text-[length:var(--tb-text-body)]",
        className,
      )}
    >
      <Plus
        className="h-3.5 w-3.5 shrink-0 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
        aria-hidden="true"
      />
      Add task
    </button>
  );
}

/**
 * A column's single-line smart "add task" field. Board and stage are fixed by the column; dates,
 * priority, labels and recurrence come from the text. Enter adds and keeps the field open.
 */
export function QuickAdd({
  boardId,
  stageId,
  stageName,
  position,
  inputRef,
  onCancel,
  onLeaveEmpty,
  className,
}: QuickAddProps) {
  const leaveTimer = useRef<number | undefined>(undefined);
  // Lowest position handed out so far, so quick entries stay newest-first even before the column refetches.
  const lowestRef = useRef<number | null>(null);
  const quick = useQuickAdd({
    lockedBoardId: boardId,
    stageId,
    nextPosition: () => {
      const lowest = lowestRef.current;
      const next = lowest === null ? position : Math.min(position ?? lowest, lowest - 1000);
      if (next !== undefined) lowestRef.current = next;
      return next;
    },
    onCreated: (created) => {
      lowestRef.current = Math.min(lowestRef.current ?? created.position, created.position);
    },
  });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only notices focus leaving the field inside
    <div
      className={cn(
        "group rounded-[var(--radius-md)] border border-border-strong bg-surface px-2 focus-within:border-accent",
        className,
      )}
      onFocus={() => window.clearTimeout(leaveTimer.current)}
      onBlur={() => {
        // Focus may only be on its way to the syntax help, which React counts as inside. Switching to
        // another window is not leaving either.
        window.clearTimeout(leaveTimer.current);
        if (quick.text.trim() || !document.hasFocus()) return;
        leaveTimer.current = window.setTimeout(onLeaveEmpty, 0);
      }}
    >
      <div className="flex items-center gap-1.5">
        <Plus className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
        <HighlightedInput
          ref={inputRef}
          value={quick.text}
          onValueChange={quick.setText}
          onKeyDown={(event) => {
            quick.onKeyDown(event);
            // Escape with the syntax help open has already closed that, and only that.
            if (event.key === "Escape" && !event.defaultPrevented) {
              event.preventDefault();
              event.stopPropagation();
              quick.setText("");
              onCancel();
            }
          }}
          tokens={quick.parsed.tokens}
          unknownLabels={quick.parsed.unknownLabels}
          ignoredKinds={quick.parsed.boardIgnored ? ["board"] : []}
          placeholder="Add task"
          aria-label={`Add task to ${stageName}`}
          textClassName="h-7.5 text-sm pointer-coarse:h-10 pointer-coarse:text-[length:var(--tb-text-input)]"
          maxLength={500}
        />
        <QuickAddHelp place="column" className="-mr-1 opacity-0 group-focus-within:opacity-100" />
      </div>
      <QuickAddSummary quick={quick} className="pb-1.5 pl-5" />
    </div>
  );
}
