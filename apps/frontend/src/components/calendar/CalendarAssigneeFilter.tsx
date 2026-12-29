import { Check, ChevronDown, Search, User, UserCheck, Users } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useMe, useUsers } from "../../api/hooks";
import { offLabel } from "../../lib/assigning";
import {
  type CalendarFilterOption,
  calendarAssigneeLabel,
  calendarAssigneeOptions,
} from "../../lib/calendarFilter";
import { cn } from "../../lib/cn";
import { Button, Input, Popover, PopoverContent, PopoverList, PopoverTrigger } from "../../ui";
import { Avatar, UnassignedIcon } from "../Avatar";

const ROW =
  "flex h-7 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-sm text-ink outline-none hover:bg-surface-hover focus-visible:bg-surface-hover pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-2.5 pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]";

function OptionIcon({ option }: { option: CalendarFilterOption }) {
  if (option.kind === "everyone") {
    return <Users className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />;
  }
  if (option.kind === "mine") {
    return <UserCheck className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />;
  }
  if (option.kind === "me") {
    return <User className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />;
  }
  if (option.kind === "unassigned") return <UnassignedIcon size="sm" />;
  return option.user ? <Avatar user={option.user} size="sm" /> : null;
}

/** The calendar's assignee filter: a button and a searchable picker instead of a plain select. */
export function CalendarAssigneeFilter({
  value,
  onChange,
  onClosedFocus,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Where focus goes when the picker closes; null falls back to the trigger. */
  onClosedFocus?: () => HTMLElement | null;
}) {
  const { data: users = [] } = useUsers();
  const { data: me } = useMe();
  const meId = me?.user?.id;
  const meName = me?.user?.username ?? me?.user?.email ?? "You";
  const viewer = useMemo(() => (meId ? { id: meId, username: meName } : null), [meId, meName]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const baseId = useId().replace(/:/g, "");
  const listId = `calendar-assignee-${baseId}`;
  const optionId = (index: number) => `${listId}-opt-${index}`;
  const label = calendarAssigneeLabel(value, users);
  const all = useMemo(() => calendarAssigneeOptions(users, viewer, value), [users, viewer, value]);
  const needle = query.trim().toLowerCase();
  const options = useMemo(
    () => all.filter((option) => !needle || option.label.toLowerCase().includes(needle)),
    [all, needle],
  );
  const activeIndex = options.length === 0 ? 0 : Math.min(active, options.length - 1);
  const activeOption = options[activeIndex] ? optionId(activeIndex) : undefined;

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    const currentIndex = all.findIndex((option) => option.value === value);
    if (currentIndex >= 0) setActive(currentIndex);
  }, [open, all, value]);

  useEffect(() => {
    if (!activeOption) return;
    listRef.current?.querySelector(`[id="${activeOption}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeOption]);

  const pick = (option: CalendarFilterOption | undefined) => {
    if (!option) return;
    onChange(option.value);
    setOpen(false);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => Math.min(options.length - 1, current + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => Math.max(0, current - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(options[activeIndex]);
    } else if (event.key === "Escape" && query) {
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          size="sm"
          variant="secondary"
          aria-label={`Filter tasks by assignee: ${label}`}
          aria-haspopup="listbox"
          aria-expanded={open}
          className="max-w-full max-sm:w-full max-sm:justify-between"
        >
          <User className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
          <span className="min-w-0 truncate">{label}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-64 max-w-[calc(100vw-16px)] p-2"
        onCloseAutoFocus={(event) => {
          const target = onClosedFocus?.() ?? triggerRef.current;
          if (!target?.isConnected) return;
          event.preventDefault();
          target.focus({ preventScroll: true });
        }}
      >
        <div className="space-y-2">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted pointer-coarse:left-3 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
              aria-hidden="true"
            />
            <Input
              autoFocus
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={onKeyDown}
              placeholder="Search people…"
              aria-label="Filter tasks by assignee"
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={activeOption}
              aria-autocomplete="list"
              maxLength={100}
              className="h-7 pl-7! text-sm pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:pl-9! pointer-coarse:text-[length:var(--tb-text-input)]"
            />
          </div>
          <div ref={listRef} id={listId} role="listbox" aria-label="Assignee filter options">
            <PopoverList>
              {options.length === 0 && <p className="px-2 py-2 text-xs text-ink-muted">No matching people</p>}
              {options.map((option, index) => {
                const selected = option.value === value;
                return (
                  <button
                    key={option.value}
                    id={optionId(index)}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    tabIndex={-1}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => setActive(index)}
                    onClick={() => pick(option)}
                    className={cn(
                      ROW,
                      index === activeIndex && "bg-surface-hover",
                      option.user?.disabled && "text-ink-muted",
                    )}
                  >
                    <OptionIcon option={option} />
                    <span className="min-w-0 flex-1 truncate" title={option.label}>
                      {option.label}
                    </span>
                    {option.user?.disabled && (
                      <span className="shrink-0 text-2xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                        {offLabel(option.user)}
                      </span>
                    )}
                    {selected && <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />}
                  </button>
                );
              })}
            </PopoverList>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
