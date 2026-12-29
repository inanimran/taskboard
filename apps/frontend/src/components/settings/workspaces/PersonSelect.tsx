import { Check, ChevronDown, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { cn } from "../../../lib/cn";
import { Input, Popover, PopoverContent, PopoverList, PopoverTrigger } from "../../../ui";
import { Avatar } from "../../Avatar";

const SEARCH_FROM = 8;

export type Choice = { id: string; username: string };

/** A field that picks one person out of a list, with a search once the list is long. */
export function PersonSelect({
  id,
  label,
  people,
  value,
  meId,
  onChange,
  placeholder = "Choose a person…",
  searchLabel = "Search accounts…",
  disabled = false,
}: {
  id: string;
  label: string;
  people: readonly Choice[];
  value: string | null;
  meId?: string;
  onChange: (id: string) => void;
  placeholder?: string;
  searchLabel?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const picked = people.find((person) => person.id === value);
  const searchable = people.length >= SEARCH_FROM;
  const found = useMemo(() => {
    const wanted = query.trim().toLowerCase();
    return people.filter((person) => person.username.toLowerCase().includes(wanted));
  }, [people, query]);
  const at = Math.min(active, Math.max(0, found.length - 1));

  const pick = (person: Choice | undefined) => {
    if (!person) return;
    onChange(person.id);
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setQuery("");
        setActive(
          Math.max(
            0,
            people.findIndex((person) => person.id === value),
          ),
        );
      }}
    >
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          disabled={disabled}
          aria-label={`${label}: ${picked?.username ?? "nobody yet"}`}
          className="inline-flex h-7 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-md)] border border-border-strong bg-surface px-2 text-sm text-ink focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-surface-hover pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]"
        >
          {picked ? (
            <>
              <Avatar user={picked} size="sm" />
              <span className="min-w-0 truncate">{picked.username}</span>
              {picked.id === meId && <span className="shrink-0 text-ink-muted">(you)</span>}
            </>
          ) : (
            <span className="truncate text-ink-muted">{placeholder}</span>
          )}
          <ChevronDown
            className="ml-auto h-3.5 w-3.5 shrink-0 text-ink-muted pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
            aria-hidden="true"
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[var(--radix-popover-trigger-width)] min-w-60 p-2"
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            setActive(Math.min(found.length - 1, Math.max(0, at + step)));
          } else if (event.key === "Enter") {
            event.preventDefault();
            pick(found[at]);
          }
        }}
      >
        <div className="space-y-2">
          {searchable && (
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted pointer-coarse:left-3 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
                aria-hidden="true"
              />
              <Input
                autoFocus
                aria-label={searchLabel.replace("…", "")}
                placeholder={searchLabel}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActive(0);
                }}
                className="pl-7! pointer-coarse:pl-9!"
              />
            </div>
          )}
          {/* The popover itself has the focus while there is no search, so the arrows work either way. */}
          <div role="listbox" aria-label={label}>
            <PopoverList>
              {found.length === 0 && <p className="px-2 py-2 text-xs text-ink-muted">Nobody matches.</p>}
              {found.map((person, index) => (
                <button
                  key={person.id}
                  type="button"
                  role="option"
                  aria-selected={person.id === value}
                  tabIndex={-1}
                  ref={index === at ? (row) => row?.scrollIntoView({ block: "nearest" }) : undefined}
                  onMouseMove={() => setActive(index)}
                  onClick={() => pick(person)}
                  className={cn(
                    "flex h-7 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-sm text-ink pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-2.5 pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]",
                    index === at && "bg-surface-hover",
                  )}
                >
                  <Avatar user={person} />
                  <span className="min-w-0 flex-1 truncate" title={person.username}>
                    {person.username}
                  </span>
                  {person.id === meId && (
                    <span className="shrink-0 text-2xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                      You
                    </span>
                  )}
                  {person.id === value && (
                    <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                  )}
                </button>
              ))}
            </PopoverList>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
