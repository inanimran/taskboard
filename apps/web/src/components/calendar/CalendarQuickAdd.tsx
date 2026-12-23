import { useEffect, useRef } from "react";
import { HighlightedInput } from "../quick-add/HighlightedInput";
import { QuickAddSummary } from "../quick-add/QuickAddSummary";
import { useQuickAdd } from "../quick-add/useQuickAdd";

/** Inline quick add with the clicked day already filled in as a date token. */
export function CalendarQuickAdd({ day, onDone }: { day: string; onDone: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const quick = useQuickAdd({
    place: `calendar:${day}`,
    labelsEnabled: true,
    defaultDue: day,
    onSubmitted: () => onDone(),
  });
  const { setText } = quick;
  const initialisedRef = useRef<string | null>(null);

  useEffect(() => {
    if (initialisedRef.current === day) return;
    initialisedRef.current = day;
    setText("");
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(0, 0);
    });
    return () => cancelAnimationFrame(frame);
  }, [day, setText]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: stops a click in the editor from opening another quick add
    <div
      className="rounded-[var(--radius-md)] border border-border-strong bg-surface p-1 dark:bg-surface-subtle shadow-[var(--tb-shadow-pop)]"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div className="flex items-center">
        <HighlightedInput
          ref={inputRef}
          value={quick.text}
          onValueChange={quick.setText}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onDone();
              return;
            }
            quick.onKeyDown(event);
          }}
          tokens={quick.parsed.tokens}
          unknownLabels={quick.parsed.unknownLabels}
          ignoredKinds={quick.parsed.boardIgnored ? ["board"] : []}
          placeholder="Add task"
          aria-label={`Add task on ${day}`}
          data-calendar-quick-add={day}
          textClassName="h-7 px-1 text-sm pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-2 pointer-coarse:text-[length:var(--tb-text-input)]"
          maxLength={500}
        />
      </div>
      <QuickAddSummary quick={quick} className="px-1 pb-1" />
    </div>
  );
}
