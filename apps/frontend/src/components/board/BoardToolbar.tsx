import type { BoardProperty, PropertyType } from "@taskboard/client";
import { Check, ChevronRight, ListFilter, Search, X } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { PROPERTY_TYPE_META, parsePropertyNumber, parsePropertyUrl } from "../../api/hooks/properties";
import { offLabel, offSuffix } from "../../lib/assigning";
import { cn } from "../../lib/cn";
import { isDateString } from "../../lib/date";
import { useIsMobile } from "../../lib/useMediaQuery";
import {
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Input,
  Kbd,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../../ui";
import { Avatar, UnassignedIcon } from "../Avatar";
import type { FilterDef } from "./filterDefs";
import type { BoardFilters } from "./search";

/** A labelled top bar button that folds to its icon on a narrow bar. */
export const BAR_BUTTON =
  "px-1.5! @min-[700px]/bar:px-2.5! pointer-coarse:min-w-[var(--tb-control-h)] pointer-coarse:px-0! @min-[700px]/bar:pointer-coarse:px-3! pointer-coarse:[&>svg]:h-[var(--tb-icon)] pointer-coarse:[&>svg]:w-[var(--tb-icon)]";

type FilterMenuProps = {
  /** The active filters, with `q` as it is being typed. */
  filters: BoardFilters;
  defs: FilterDef[];
  properties: readonly BoardProperty[];
  onChange: (patch: Partial<BoardFilters>) => void;
};

const ROW =
  "flex h-7 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-sm text-ink outline-none hover:bg-surface-hover focus-visible:bg-surface-hover aria-expanded:bg-surface-hover pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-2.5 pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:[&>svg]:h-[var(--tb-icon-sm)] pointer-coarse:[&>svg]:w-[var(--tb-icon-sm)]";

export interface BoardFilterButtonProps extends FilterMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onTextChange: (text: string) => void;
}

/** The Filter button in the top bar: a text field on top, the filters below, each with its own menu. */
export function BoardFilterButton({
  open,
  onOpenChange,
  filters,
  defs,
  properties,
  onTextChange,
  onChange,
}: BoardFilterButtonProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const isMobile = useIsMobile();
  /** What had focus when a key opened the filter; focus goes back there, not to the button. */
  const openerRef = useRef<HTMLElement | null>(null);

  // The rows read as one list: arrows walk through it and back into the field, Right opens a row.
  const onRowKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-filter-row]") ?? [])];
    const index = rows.indexOf(event.currentTarget);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = index + (event.key === "ArrowDown" ? 1 : -1);
      (next < 0 ? inputRef.current : rows[next])?.focus();
    } else if (event.key === "ArrowRight" && event.currentTarget.getAttribute("aria-haspopup")) {
      // The menu button opens on Enter; Right does the same, as it would in a submenu.
      event.preventDefault();
      event.currentTarget.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    }
  };

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          aria-label="Filter"
          className={cn(BAR_BUTTON, "aria-expanded:bg-surface-hover")}
        >
          <ListFilter className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden @min-[700px]/bar:inline">Filter</span>
          <span className="hidden @min-[960px]/bar:inline-flex">
            <Kbd variant="plain">f</Kbd>
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={8}
        aria-label="Filter tasks"
        className="w-64 p-1 pointer-coarse:w-76"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const active = document.activeElement;
          openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
          inputRef.current?.focus();
          inputRef.current?.select();
        }}
        onEscapeKeyDown={(event) => {
          // The first Escape in a filled field empties it, the next one closes.
          if (document.activeElement !== inputRef.current || !filters.q) return;
          event.preventDefault();
          onTextChange("");
        }}
        onInteractOutside={() => {
          openerRef.current = null;
        }}
        onCloseAutoFocus={(event) => {
          const opener = openerRef.current;
          if (!opener?.isConnected) return;
          event.preventDefault();
          opener.focus({ preventScroll: true });
        }}
      >
        <div className="relative border-b border-border pb-1">
          <Search
            className="pointer-events-none absolute left-2 top-3.5 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted pointer-coarse:left-2.5 pointer-coarse:top-5.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            type="search"
            value={filters.q}
            onChange={(event) => onTextChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                onOpenChange(false);
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                listRef.current?.querySelector<HTMLElement>("[data-filter-row]")?.focus();
              }
            }}
            placeholder="Title, description, label or id"
            aria-label="Filter tasks by text"
            className="h-7 w-full bg-transparent pl-7 pr-2 text-sm text-ink outline-none placeholder:text-ink-muted [&::-webkit-search-cancel-button]:hidden pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:pl-9 pointer-coarse:text-[length:var(--tb-text-input)]"
          />
        </div>
        <div ref={listRef} className="pt-1">
          {defs.map((def) =>
            def.toggle ? (
              <button
                key={def.key}
                type="button"
                data-filter-row
                aria-pressed={def.active}
                onClick={() => def.toggle && onChange(def.toggle)}
                onKeyDown={onRowKeyDown}
                className={ROW}
              >
                <def.icon className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
                {def.label}
                {def.active && <Check className="ml-auto h-3.5 w-3.5 text-accent" aria-hidden="true" />}
              </button>
            ) : (
              <DropdownMenu key={def.key}>
                <DropdownMenuTrigger asChild>
                  <button type="button" data-filter-row onKeyDown={onRowKeyDown} className={ROW}>
                    <def.icon className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
                    <span className="shrink-0">{def.label}</span>
                    <span
                      className={cn(
                        "ml-auto min-w-0 truncate text-xs",
                        def.active ? "text-accent" : "text-ink-muted",
                      )}
                    >
                      {def.chipName ? `${def.chipName}: ${def.value}` : def.value}
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  side={isMobile ? "bottom" : "left"}
                  align={isMobile ? "end" : "start"}
                  sideOffset={isMobile ? 4 : 8}
                  collisionPadding={8}
                  className="max-w-[min(18rem,calc(100vw-16px))]"
                >
                  <FilterMenu def={def} filters={filters} properties={properties} onChange={onChange} />
                </DropdownMenuContent>
              </DropdownMenu>
            ),
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export interface BoardFilterChipsProps extends FilterMenuProps {
  shown: number;
  onTextChange: (text: string) => void;
  onEditText: () => void;
  onClear: () => void;
}

/**
 * The active filters under the top bar. Only there while something is filtered; it opens and closes
 * in 120 ms and keeps the last chips while it closes, so they don't vanish before the row does.
 */
export function BoardFilterChips({
  filters,
  defs,
  properties,
  shown,
  onChange,
  onTextChange,
  onEditText,
  onClear,
}: BoardFilterChipsProps) {
  const text = filters.q.trim();
  const active = defs.filter((def) => def.active);
  const open = active.length > 0 || text !== "";
  const last = useRef({ active, text, shown });
  if (open) last.current = { active, text, shown };
  const view = last.current;
  const rowRef = useRef<HTMLDivElement>(null);
  /** The focused chip is about to go: keep focus in the row, on what takes its place. */
  const keepFocus = () =>
    requestAnimationFrame(() =>
      rowRef.current?.querySelector<HTMLElement>("[data-filter-chip] button")?.focus({ preventScroll: true }),
    );

  return (
    <div
      inert={!open}
      className={cn(
        "grid shrink-0 bg-bg transition-[grid-template-rows,opacity] duration-[120ms] ease-out",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <div
          ref={rowRef}
          className="flex h-8 items-end gap-2 px-5 pointer-coarse:h-13 pointer-coarse:items-center"
        >
          <ul
            aria-label="Active filters"
            className="flex min-w-0 items-center gap-1.5 overflow-x-auto [scrollbar-width:none]"
          >
            {view.text && (
              <FilterChip
                name="Text"
                value={view.text}
                onRemove={() => {
                  onTextChange("");
                  keepFocus();
                }}
              >
                <button type="button" onClick={onEditText} className={CHIP_BUTTON}>
                  <ChipText name="Text" value={view.text} />
                </button>
              </FilterChip>
            )}
            {view.active.map((def) => (
              <FilterChip
                key={def.key}
                name={def.label}
                value={def.value}
                onRemove={() => {
                  onChange(def.cleared);
                  keepFocus();
                }}
              >
                {def.toggle ? (
                  <span className="pl-2 pr-1 font-medium text-ink">{def.label}</span>
                ) : (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button type="button" className={CHIP_BUTTON}>
                        <ChipText name={def.chipName ?? def.label} value={def.value} />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="start"
                      collisionPadding={8}
                      className="max-w-[min(18rem,calc(100vw-16px))]"
                    >
                      <FilterMenu def={def} filters={filters} properties={properties} onChange={onChange} />
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </FilterChip>
            ))}
          </ul>
          <Button size="sm" variant="ghost" onClick={onClear}>
            Clear
          </Button>
          <span
            className="ml-auto flex h-6 shrink-0 items-center whitespace-nowrap text-xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]"
            aria-live="polite"
          >
            {view.shown} {view.shown === 1 ? "task" : "tasks"}
          </span>
        </div>
      </div>
    </div>
  );
}

const CHIP_BUTTON =
  "inline-flex h-full min-w-0 cursor-pointer items-center rounded-l-[inherit] pl-2 pr-1 outline-none hover:text-ink focus-visible:bg-surface-hover focus-visible:text-ink";

function ChipText({ name, value }: { name: string; value: string }) {
  return (
    <span className="max-w-56 truncate">
      {name}: <span className="font-medium text-ink">{value}</span>
    </span>
  );
}

function FilterChip({
  name,
  value,
  onRemove,
  children,
}: {
  name: string;
  value: string;
  onRemove: () => void;
  children: React.ReactNode;
}) {
  return (
    <li
      data-filter-chip
      className="inline-flex h-6 shrink-0 items-center rounded-[var(--radius-md)] border border-border bg-surface text-xs text-ink-secondary pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:text-[length:var(--tb-text-secondary)]"
    >
      {children}
      <button
        type="button"
        aria-label={`Remove filter ${name}${value ? `: ${value}` : ""}`}
        onClick={onRemove}
        className="inline-flex h-full w-6 shrink-0 cursor-pointer items-center justify-center rounded-r-[inherit] text-ink-muted outline-none hover:bg-surface-hover hover:text-ink focus-visible:bg-surface-hover focus-visible:text-ink pointer-coarse:w-[var(--tb-hit-sm)]"
      >
        <X className="h-3 w-3 pointer-coarse:h-4 pointer-coarse:w-4" aria-hidden="true" />
      </button>
    </li>
  );
}

function FilterMenu({
  def,
  filters,
  properties,
  onChange,
}: Omit<FilterMenuProps, "defs"> & { def: FilterDef }) {
  if (def.key === "property") {
    return <PropertiesMenuItems properties={properties} filters={filters} onChange={onChange} />;
  }
  return <FilterOptions def={def} onChange={onChange} />;
}

type PropertyFilterProps = {
  properties: readonly BoardProperty[];
  filters: BoardFilters;
  onChange: (patch: Partial<BoardFilters>) => void;
};

function PropertyTypeIcon({ type }: { type: PropertyType | string }) {
  const Icon = PROPERTY_TYPE_META[type as PropertyType]?.icon ?? PROPERTY_TYPE_META.text.icon;
  return <Icon className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />;
}

function PropertiesMenuItems({ properties, filters, onChange }: PropertyFilterProps) {
  return (
    <>
      {filters.prop && (
        <>
          <DropdownMenuItem
            onSelect={() => onChange({ prop: null, propOp: "equals", propVal: "" })}
            className="text-accent"
          >
            Clear property filter
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      {properties.map((property) => (
        <DropdownMenuSub key={property.id}>
          <DropdownMenuSubTrigger>
            <PropertyTypeIcon type={property.type} />
            <span className="min-w-0 truncate">{property.name}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <PropertyFilterOptions property={property} filters={filters} onChange={onChange} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      ))}
    </>
  );
}

function PropertyFilterOptions({
  property,
  filters,
  onChange,
}: {
  property: BoardProperty;
  filters: BoardFilters;
  onChange: (patch: Partial<BoardFilters>) => void;
}) {
  const active = filters.prop === property.id;
  const [text, setText] = useState(() => (active && filters.propOp === "equals" ? filters.propVal : ""));
  const parseEquals = (value: string): string | null => {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (property.type === "number") {
      const parsed = parsePropertyNumber(trimmed);
      return parsed.ok && parsed.value !== null ? String(parsed.value) : null;
    }
    if (property.type === "url") {
      const parsed = parsePropertyUrl(trimmed);
      return parsed.ok && parsed.value !== null ? parsed.value : null;
    }
    if (property.type === "date") return isDateString(trimmed) ? trimmed : null;
    return trimmed;
  };
  const trimmedText = text.trim();
  const equalsValue = trimmedText ? parseEquals(trimmedText) : null;
  const invalid = trimmedText !== "" && equalsValue === null;
  const invalidHint =
    property.type === "number"
      ? "Enter a finite number"
      : property.type === "url"
        ? "Enter an http or https URL"
        : property.type === "date"
          ? "Enter a date as YYYY-MM-DD"
          : "";
  const applyEquals = (value: string) => {
    const normalized = parseEquals(value);
    if (!normalized) return;
    onChange({ prop: property.id, propOp: "equals", propVal: normalized });
  };
  const isEmpty = () => onChange({ prop: property.id, propOp: "is_empty", propVal: "" });
  const isNotEmpty = () => onChange({ prop: property.id, propOp: "is_not_empty", propVal: "" });
  const activeEquals = active && filters.propOp === "equals";

  if (property.type === "select" || property.type === "multi_select") {
    return (
      <>
        {property.options.map((option) => (
          <DropdownMenuItem
            key={option.id}
            onSelect={() => onChange({ prop: property.id, propOp: "equals", propVal: option.id })}
          >
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full bg-ink-muted"
              style={option.color ? { backgroundColor: option.color } : undefined}
            />
            <span className="min-w-0 truncate">{option.name}</span>
            {activeEquals && filters.propVal === option.id && (
              <Check className="ml-auto h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
            )}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={isEmpty}>
          Is empty
          {active && filters.propOp === "is_empty" && (
            <Check className="ml-auto h-3.5 w-3.5 text-accent" aria-hidden="true" />
          )}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={isNotEmpty}>
          Is not empty
          {active && filters.propOp === "is_not_empty" && (
            <Check className="ml-auto h-3.5 w-3.5 text-accent" aria-hidden="true" />
          )}
        </DropdownMenuItem>
      </>
    );
  }

  if (property.type === "checkbox") {
    return (
      <>
        <DropdownMenuItem onSelect={() => onChange({ prop: property.id, propOp: "equals", propVal: "true" })}>
          Is checked
          {activeEquals && filters.propVal === "true" && (
            <Check className="ml-auto h-3.5 w-3.5 text-accent" aria-hidden="true" />
          )}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => onChange({ prop: property.id, propOp: "equals", propVal: "false" })}
        >
          Is unchecked
          {activeEquals && filters.propVal === "false" && (
            <Check className="ml-auto h-3.5 w-3.5 text-accent" aria-hidden="true" />
          )}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={isEmpty}>
          Is empty
          {active && filters.propOp === "is_empty" && (
            <Check className="ml-auto h-3.5 w-3.5 text-accent" aria-hidden="true" />
          )}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={isNotEmpty}>
          Is not empty
          {active && filters.propOp === "is_not_empty" && (
            <Check className="ml-auto h-3.5 w-3.5 text-accent" aria-hidden="true" />
          )}
        </DropdownMenuItem>
      </>
    );
  }

  return (
    <>
      <form
        className="flex items-center gap-1 p-1"
        onSubmit={(event) => {
          event.preventDefault();
          applyEquals(text);
        }}
      >
        <Input
          placeholder="Equals…"
          value={text}
          aria-label={`${property.name} equals`}
          aria-invalid={invalid || undefined}
          title={invalid ? invalidHint : undefined}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") {
              event.preventDefault();
              applyEquals(text);
            } else if (event.key !== "Escape") {
              event.stopPropagation();
            }
          }}
          className={cn("h-7 min-w-0 flex-1 text-sm", invalid && "border-danger focus:border-danger")}
        />
        <Button size="md" variant="secondary" type="submit" disabled={!trimmedText || invalid}>
          Apply
        </Button>
      </form>
      {invalid && (
        <p role="alert" className="px-2 pb-1 text-2xs text-danger">
          {invalidHint}
        </p>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={isEmpty}>
        Is empty
        {active && filters.propOp === "is_empty" && (
          <Check className="ml-auto h-3.5 w-3.5 text-accent" aria-hidden="true" />
        )}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={isNotEmpty}>
        Is not empty
        {active && filters.propOp === "is_not_empty" && (
          <Check className="ml-auto h-3.5 w-3.5 text-accent" aria-hidden="true" />
        )}
      </DropdownMenuItem>
    </>
  );
}

function OptionMark({ option }: { option: FilterDef["options"][number] }) {
  if (option.unassigned) return <UnassignedIcon size="sm" />;
  if (option.user) {
    return <Avatar user={option.user} size="sm" label={`${option.user.username}${offSuffix(option.user)}`} />;
  }
  if (option.color !== undefined) {
    return (
      <span
        aria-hidden="true"
        className="h-2 w-2 shrink-0 rounded-full bg-ink-muted"
        style={option.color ? { backgroundColor: option.color } : undefined}
      />
    );
  }
  return null;
}

function FilterOptions({
  def,
  onChange,
}: {
  def: FilterDef;
  onChange: (patch: Partial<BoardFilters>) => void;
}) {
  if (def.options.length === 0) {
    return <p className="px-2 py-1.5 text-xs text-ink-muted">{def.emptyText}</p>;
  }
  if (!def.searchable) {
    return def.options.map((option) => (
      <DropdownMenuCheckboxItem
        key={option.key}
        checked={option.checked}
        onSelect={def.multiple ? (event) => event.preventDefault() : undefined}
        onCheckedChange={() => onChange(option.patch)}
      >
        <OptionMark option={option} />
        <span className="min-w-0 flex-1 truncate">{option.label}</span>
        {option.user?.disabled && (
          <span className="ml-auto shrink-0 text-2xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
            {offLabel(option.user)}
          </span>
        )}
      </DropdownMenuCheckboxItem>
    ));
  }
  return <SearchableFilterOptions def={def} onChange={onChange} />;
}

function SearchableFilterOptions({
  def,
  onChange,
}: {
  def: FilterDef;
  onChange: (patch: Partial<BoardFilters>) => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const baseId = useId().replace(/:/g, "");
  const listId = `filter-options-${baseId}`;
  const optionId = (index: number) => `${listId}-opt-${index}`;
  useEffect(() => {
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, []);
  const needle = query.trim().toLowerCase();
  const options = def.options.filter((option) => !needle || option.label.toLowerCase().includes(needle));
  const activeIndex = options.length === 0 ? 0 : Math.min(active, options.length - 1);
  const activeId = options[activeIndex] ? optionId(activeIndex) : undefined;
  useEffect(() => {
    if (!activeId) return;
    rowsRef.current?.querySelector(`[id="${activeId}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => Math.min(options.length - 1, current + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => Math.max(0, current - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const option = options[activeIndex];
      if (option) onChange(option.patch);
    } else if (event.key !== "Escape") {
      event.stopPropagation();
    }
  };
  return (
    <div className="w-60 max-w-full p-1">
      <div className="relative border-b border-border pb-1">
        <Search
          className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
          aria-hidden="true"
        />
        <Input
          ref={inputRef}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          placeholder="Filter people…"
          aria-label="Filter people"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={activeId}
          aria-autocomplete="list"
          className="h-7 pl-7! text-sm pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:pl-9! pointer-coarse:text-[length:var(--tb-text-input)]"
        />
      </div>
      <div
        ref={rowsRef}
        id={listId}
        role="listbox"
        aria-multiselectable="true"
        aria-label="Assignee filter options"
        className="tb-menu-scroll mt-1 max-h-56 overflow-y-auto [scrollbar-gutter:stable] pointer-coarse:max-h-[22rem]"
      >
        {options.length === 0 && <p className="px-2 py-2 text-xs text-ink-muted">No matching people</p>}
        {options.map((option, index) => (
          <button
            key={option.key}
            id={optionId(index)}
            type="button"
            role="option"
            aria-selected={option.checked}
            onMouseDown={(event) => event.preventDefault()}
            onMouseMove={() => setActive(index)}
            onClick={() => onChange(option.patch)}
            className={cn(ROW, index === activeIndex && "bg-surface-hover")}
          >
            <span
              aria-hidden="true"
              className={cn(
                "flex h-4 w-4 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border",
                option.checked
                  ? "border-accent-solid bg-accent-solid text-accent-ink"
                  : "border-border-strong bg-surface",
              )}
            >
              {option.checked && <Check className="h-3 w-3 stroke-[2.5]" />}
            </span>
            <OptionMark option={option} />
            <span className="min-w-0 flex-1 truncate" title={option.label}>
              {option.label}
            </span>
            {option.user?.disabled && (
              <span className="shrink-0 text-2xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                {offLabel(option.user)}
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}
