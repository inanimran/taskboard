import { Search, X } from "lucide-react";
import { cn } from "../../lib/cn";
import { Input } from "../../ui";

/** From this many rows on, a list in Settings gets its search and filter. */
export const TOOLBAR_FROM = 10;

/** Search and a filter by status above a long list. */
export function ListToolbar<Filter extends string>({
  search,
  onSearch,
  searchLabel,
  placeholder,
  filter,
  onFilter,
  filters,
}: {
  search: string;
  onSearch: (search: string) => void;
  searchLabel: string;
  placeholder: string;
  filter: Filter;
  onFilter: (filter: Filter) => void;
  filters: ReadonlyArray<{ value: Filter; label: string; count: number }>;
}) {
  return (
    <div className="flex flex-col gap-2 border-b border-border p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="relative min-w-0 flex-1">
        <Search
          className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted pointer-coarse:left-3 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
          aria-hidden="true"
        />
        <Input
          type="text"
          aria-label={searchLabel}
          placeholder={placeholder}
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          className="pl-7! pr-8! pointer-coarse:pl-9! pointer-coarse:pr-12!"
        />
        {search && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => onSearch("")}
            className="absolute right-0.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-[var(--radius-sm)] text-ink-muted hover:bg-surface-hover hover:text-ink cursor-pointer pointer-coarse:right-0 pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:w-[var(--tb-control-h)]"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        )}
      </div>
      <fieldset
        aria-label="Filter status"
        className="m-0 grid h-7 w-full min-w-0 grid-cols-3 rounded-[var(--radius-md)] border border-border-strong/80 bg-surface p-px pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:border-0 pointer-coarse:ring-1 pointer-coarse:ring-inset pointer-coarse:ring-border-strong/80 sm:inline-flex sm:w-auto"
      >
        <legend className="sr-only">Filter status</legend>
        {filters.map(({ value, label, count }) => {
          const active = filter === value;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={active}
              onClick={() => onFilter(value)}
              className={cn(
                "flex h-6 min-w-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[var(--radius-sm)] px-2 text-xs transition-colors duration-100 pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:rounded-[var(--radius-md)] pointer-coarse:px-1 pointer-coarse:text-[length:var(--tb-text-secondary)] cursor-pointer",
                active ? "bg-surface-active font-medium text-ink" : "text-ink-secondary hover:text-ink",
              )}
            >
              <span>{label}</span>
              <span className="tabular-nums">({count})</span>
            </button>
          );
        })}
      </fieldset>
    </div>
  );
}

/** What a list says when the search or filter leaves nothing. */
export function NoMatches({
  text,
  isFiltered,
  onReset,
}: {
  text: string;
  /** Whether only the filter hides everything, not a search. */
  isFiltered: boolean;
  onReset: () => void;
}) {
  return (
    <div className="px-4 py-6 text-center">
      <p className="break-words text-sm text-ink-secondary pointer-coarse:text-[length:var(--tb-text-body)]">
        {text}
      </p>
      <button
        type="button"
        onClick={onReset}
        className="mt-2 inline-flex h-6 cursor-pointer items-center rounded-[var(--radius-md)] px-2 text-xs font-medium text-ink-secondary hover:bg-surface-hover hover:text-ink pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]"
      >
        {isFiltered ? "Show all" : "Clear search"}
      </button>
    </div>
  );
}
