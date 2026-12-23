import { CircleHelp } from "lucide-react";
import { useSettings } from "../../api/hooks";
import { cn } from "../../lib/cn";
import { timeFormatOf } from "../../lib/date";
import { Kbd, Popover, PopoverContent, PopoverTrigger } from "../../ui";

const TIME_EXAMPLES: Record<"auto" | "12h" | "24h", string[]> = {
  auto: ["9am", "5:30pm", "17:30", "at 9am"],
  "12h": ["9am", "5:30pm", "at 5:30pm"],
  "24h": ["09:00", "17:30", "at 17:30"],
};

const SYNTAX: Array<{ term: string; examples: string[]; note?: string }> = [
  {
    term: "Date",
    examples: ["today", "tomorrow", "fri", "on sat", "next week", "in 3 days", "dec 24", "2027-01-05"],
  },
  { term: "Time", examples: TIME_EXAMPLES.auto },
  {
    term: "Priority",
    examples: ["!high", "!normal", "!low", "p1", "p2", "p3"],
    note: "p1–p3 not as the first word",
  },
  { term: "Label", examples: ["#bug"], note: "Tab creates a new one" },
  { term: "Board", examples: ["+KEY", "+Name"] },
  {
    term: "Repeat",
    examples: ["every day", "every weekday", "every week", "every month", "every year", "every 2 weeks"],
  },
  { term: "Literal", examples: ["\\tomorrow"], note: "keeps the word in the title" },
];

const KEYS: Array<{ keys: string; action: string }> = [
  { keys: "enter", action: "Create" },
  { keys: "shift+enter", action: "Create and add another" },
  { keys: "escape", action: "Close" },
];

/** The `?` button inside a quick-add field, listing the syntax. */
export function QuickAddHelp({ className }: { className?: string }) {
  const { data: settings } = useSettings();
  const timeExamples = TIME_EXAMPLES[timeFormatOf(settings?.timeFormat)];
  return (
    <Popover>
      <PopoverTrigger
        type="button"
        tabIndex={-1}
        aria-label="Quick add syntax"
        onMouseDown={(event) => event.preventDefault()}
        className={cn(
          "inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]",
          className,
        )}
      >
        <CircleHelp
          className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
          aria-hidden="true"
        />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[18.5rem] space-y-3 p-4"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <p className="text-sm font-medium text-ink">Type details right into the title</p>
        <dl className="grid grid-cols-[3.25rem_1fr] gap-x-2 gap-y-2 text-xs">
          {SYNTAX.map(({ term, examples, note }) => (
            <div key={term} className="contents">
              <dt className="pt-px text-ink-muted">{term}</dt>
              <dd className="flex flex-wrap items-center gap-1">
                {(term === "Time" ? timeExamples : examples).map((example) => (
                  <code
                    key={example}
                    className="whitespace-nowrap rounded-[var(--radius-sm)] bg-accent-soft px-1 font-mono text-xs text-accent"
                  >
                    {example}
                  </code>
                ))}
                {note && <span className="text-ink-muted">{note}</span>}
              </dd>
            </div>
          ))}
        </dl>
        <ul className="space-y-1 border-t border-border pt-2 text-xs text-ink-secondary">
          {KEYS.map(({ keys, action }) => (
            <li key={action} className="flex items-center gap-1">
              <Kbd>{keys}</Kbd>
              <span className="ml-1">{action}</span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
