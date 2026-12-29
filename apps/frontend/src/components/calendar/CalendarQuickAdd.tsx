import { useEffect, useRef } from "react";
import { HighlightedInput } from "../quick-add/HighlightedInput";
import { QuickAddSummary } from "../quick-add/QuickAddSummary";
import { useQuickAdd } from "../quick-add/useQuickAdd";

/** Inline quick add for one day. It stays open while there is text in it. */
export function CalendarQuickAdd({
  day,
  isPicked,
  onFocus,
  onDone,
}: {
  day: string;
  /** The day was just chosen, so the field takes the focus. */
  isPicked: boolean;
  onFocus: () => void;
  onDone: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const quick = useQuickAdd({
    place: `calendar:${day}`,
    labelsEnabled: true,
    defaultDue: day,
    onSubmitted: () => onDone(),
  });

  useEffect(() => {
    if (!isPicked) return;
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input || input === document.activeElement) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
    return () => cancelAnimationFrame(frame);
  }, [isPicked]);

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
          onFocus={onFocus}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              quick.setText("");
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
