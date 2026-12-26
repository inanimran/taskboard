import { ChevronLeft, ChevronRight } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { cn } from "../lib/cn";
import { addDays, buildMondayMonthGrid, isDateString, stepYearMonth } from "../lib/date";
import { parseQuickAdd } from "../lib/quickAdd";
import { Button, Input } from "../ui";

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const fullDate = new Intl.DateTimeFormat(undefined, { timeZone: "UTC", dateStyle: "full" });

/** The same day another month, or that month's last day. */
function inOtherMonth(day: string, delta: number): string {
  const month = stepYearMonth(day.slice(0, 7), delta);
  const last = addDays(`${stepYearMonth(month, 1)}-01`, -1);
  const wanted = `${month}-${day.slice(8)}`;
  return wanted > last ? last : wanted;
}

/** A day written as in quick add: "28 dec", "fri", "tomorrow", "2027-01-04". Null when it says anything else too. */
export function readDay(text: string, today: string): string | null {
  const typed = text.trim();
  if (isDateString(typed)) return typed;
  const { due, title, tokens } = parseQuickAdd(typed, {
    now: new Date(`${today}T12:00:00Z`),
    tz: "UTC",
    dates: true,
  });
  const onlyDate = tokens.length === 1 && tokens[0]?.kind === "date";
  return onlyDate && typeof due === "string" && isDateString(due) && !title.trim() ? due : null;
}

/** One month to pick a day from. Arrow keys move, Page Up and Down change the month, Enter picks, or type a date. */
export function DayPicker({
  value,
  today,
  onPick,
  label = "Choose a date",
}: {
  value: string | null;
  today: string;
  onPick: (day: string) => void;
  label?: string;
}) {
  const [cursor, setCursor] = useState(value && value > today ? value : today);
  const [typed, setTyped] = useState("");
  const gridRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const focusCursorRef = useRef(true);
  const typedDay = readDay(typed, today);
  const grid = buildMondayMonthGrid(cursor.slice(0, 7));

  // biome-ignore lint/correctness/useExhaustiveDependencies: focus follows the cursor
  useEffect(() => {
    if (focusCursorRef.current) gridRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
    focusCursorRef.current = true;
  }, [cursor]);

  const stepMonth = (delta: number) => {
    focusCursorRef.current = false;
    setCursor(inOtherMonth(cursor, delta));
  };

  const moveTo = (day: string) => {
    focusCursorRef.current = false;
    setCursor(day);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (
      event.key.length === 1 &&
      /[a-z0-9]/i.test(event.key) &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      inputRef.current?.focus();
      setTyped(event.key);
      return;
    }
    const steps: Record<string, string> = {
      ArrowLeft: addDays(cursor, -1),
      ArrowRight: addDays(cursor, 1),
      ArrowUp: addDays(cursor, -7),
      ArrowDown: addDays(cursor, 7),
      PageUp: inOtherMonth(cursor, -1),
      PageDown: inOtherMonth(cursor, 1),
    };
    const next = steps[event.key];
    if (!next) return;
    event.preventDefault();
    setCursor(next);
  };

  return (
    // biome-ignore lint/a11y/useSemanticElements: a compact calendar group, not a form fieldset
    <div role="group" aria-label={label}>
      <div className="mb-1 flex h-7 items-center justify-between pl-2 pointer-coarse:h-[var(--tb-control-h)]">
        <span
          aria-live="polite"
          className="text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)]"
        >
          {grid.label}
        </span>
        <span className="flex">
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            aria-label="Previous month"
            onClick={() => stepMonth(-1)}
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
          <Button size="sm" variant="ghost" iconOnly aria-label="Next month" onClick={() => stepMonth(1)}>
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </span>
      </div>
      <div
        aria-hidden="true"
        className="grid grid-cols-7 text-center text-2xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]"
      >
        {WEEKDAYS.map((name) => (
          <span key={name} className="w-8 pointer-coarse:w-[var(--tb-hit-sm)]">
            {name}
          </span>
        ))}
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move between the buttons inside */}
      <div ref={gridRef} onKeyDown={onKeyDown} className="mt-1 grid grid-cols-7">
        {grid.weeks.flat().map((day) => (
          <button
            key={day}
            type="button"
            tabIndex={day === cursor ? 0 : -1}
            aria-label={fullDate.format(new Date(`${day}T12:00:00Z`))}
            aria-current={day === today ? "date" : undefined}
            aria-pressed={day === value}
            onClick={() => onPick(day)}
            className={cn(
              "flex h-7 w-8 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-xs tabular-nums transition-colors duration-100 hover:bg-surface-hover focus-visible:outline-offset-0 pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)] pointer-coarse:text-[length:var(--tb-text-body)]",
              day === today
                ? "font-semibold text-accent"
                : day.slice(0, 7) === grid.yearMonth
                  ? "text-ink"
                  : "text-ink-muted",
              day === value && "bg-accent-soft",
            )}
          >
            {Number(day.slice(8))}
          </button>
        ))}
      </div>
      <Input
        ref={inputRef}
        type="text"
        autoComplete="off"
        spellCheck={false}
        aria-label={`${label}, typed`}
        invalid={typed.trim() !== "" && typedDay === null}
        placeholder="Type a date, like Dec 28 or fri"
        maxLength={40}
        value={typed}
        onChange={(event) => {
          const next = event.target.value;
          setTyped(next);
          const day = readDay(next, today);
          if (day) moveTo(day);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (typedDay) onPick(typedDay);
        }}
        className="mt-1.5 h-7 px-2 text-xs tabular-nums pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-input)]"
      />
    </div>
  );
}
