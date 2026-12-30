import { CircleHelp } from "lucide-react";
import { useMultiUser, useSettings } from "../../api/hooks";
import { cn } from "../../lib/cn";
import { timeFormatOf } from "../../lib/date";
import { Kbd, Popover, PopoverContent, PopoverTrigger } from "../../ui";

type Syntax = { term: string; examples: string[]; note?: string };

const TIME_EXAMPLES: Record<ReturnType<typeof timeFormatOf>, string[]> = {
  auto: ["5pm", "17:30", "at 9:30"],
  "12h": ["5pm", "at 5:30pm"],
  "24h": ["17:30", "at 9:30"],
};
const dueSyntax = (times: string[]): Syntax[] => [
  {
    term: "Date",
    examples: ["today", "tomorrow", "fri", "next week", "in 3 days", "dec 24", "2027-01-05"],
    note: "at the end of the title",
  },
  { term: "Time", examples: times, note: "with or without a date" },
  { term: "Repeat", examples: ["every day", "every weekday", "every monday", "every 2 weeks"] },
];
type Place = "home" | "column" | "dialog";

/** What works in the field at `place`. A column already says which board. */
const syntaxFor = (place: Place, times: string[], multiUser: boolean): Syntax[] => [
  ...dueSyntax(times),
  { term: "Priority", examples: ["!high", "!normal", "!low"] },
  ...(multiUser ? [{ term: "Assignee", examples: ["@alice", "@me"] }] : []),
  { term: "Label", examples: ["#bug"], note: "Tab creates a new one" },
  ...(place === "column" ? [] : [{ term: "Board", examples: ["+KEY", "+Name"] }]),
  { term: "Literal", examples: ["\\tomorrow", "\\#bug"], note: "keeps it in the title" },
];

type Key = { keys: string; action: string };
const KEEP_DATE: Key = { keys: "backspace", action: "Behind a date: keep it in the title" };
const KEYS: Record<Place, Key[]> = {
  home: [{ keys: "enter", action: "Create" }, KEEP_DATE, { keys: "escape", action: "Clear the text" }],
  column: [
    { keys: "enter", action: "Create" },
    KEEP_DATE,
    { keys: "escape", action: "Clear the text and close" },
  ],
  dialog: [
    { keys: "enter", action: "Create" },
    { keys: "shift+enter", action: "Create and add another" },
    KEEP_DATE,
    { keys: "escape", action: "Close without creating" },
  ],
};

/** The `?` button inside a quick-add field, listing the syntax. */
export function QuickAddHelp({ place, className }: { place: Place; className?: string }) {
  const multiUser = useMultiUser();
  const { data: settings } = useSettings();
  const times = TIME_EXAMPLES[timeFormatOf(settings?.personal.timeFormat)];
  const syntax = syntaxFor(place, times, multiUser);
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
          {syntax.map(({ term, examples, note }) => (
            <div key={term} className="contents">
              <dt className="pt-px text-ink-muted">{term}</dt>
              <dd className="flex flex-wrap items-center gap-1">
                {examples.map((example) => (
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
          {KEYS[place].map(({ keys, action }) => (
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
