import { CircleHelp } from "lucide-react";
import { useMultiUser } from "../../api/hooks";
import { cn } from "../../lib/cn";
import { Kbd, Popover, PopoverContent, PopoverTrigger } from "../../ui";

const BASE_SYNTAX: Array<{ term: string; examples: string[]; note?: string }> = [
  {
    term: "Priority",
    examples: ["!high", "!normal", "!low"],
  },
  { term: "Label", examples: ["#bug"], note: "Tab creates a new one" },
  { term: "Board", examples: ["+KEY", "+Name"] },
  { term: "Literal", examples: ["\\#bug"], note: "keeps it in the title" },
];
const ASSIGNEE_SYNTAX: { term: string; examples: string[]; note?: string } = {
  term: "Assignee",
  examples: ["@alice", "@me"],
};
const SYNTAX_WITH_ASSIGNEE = BASE_SYNTAX.toSpliced(1, 0, ASSIGNEE_SYNTAX);

const KEYS: Array<{ keys: string; action: string }> = [
  { keys: "enter", action: "Create" },
  { keys: "shift+enter", action: "Create and add another" },
  { keys: "escape", action: "Close" },
];

/** The `?` button inside a quick-add field, listing the syntax. */
export function QuickAddHelp({ className }: { className?: string }) {
  const multiUser = useMultiUser();
  const syntax = multiUser ? SYNTAX_WITH_ASSIGNEE : BASE_SYNTAX;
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
