import { useQueryClient } from "@tanstack/react-query";
import type { BoardProperty, PropertyOption, PropertyType, PropertyValue, Task } from "@taskboard/client";
import { PROPERTY_OPTIONS_MAX, PROPERTY_TEXT_MAX } from "@taskboard/core/browser";
import { Check, ExternalLink, Plus } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { errorMessage } from "../../api/client";
import { useUpdateProperty } from "../../api/hooks";
import {
  fetchFreshProperty,
  formatPropertyValue,
  parsePropertyUrl,
  stripUrlScheme,
} from "../../api/hooks/properties";
import { findTaskInCaches } from "../../api/hooks/taskCaches";
import { cn } from "../../lib/cn";
import { dayKey, formatDue, isDateString, safeTimezone, type TimeFormat } from "../../lib/date";
import {
  Badge,
  Button,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverList,
  PopoverTrigger,
  useToast,
} from "../../ui";
import { DayPicker } from "../DayPicker";
import { OptionDot } from "../properties/OptionDot";
import { useSaveProperty } from "../properties/useSaveProperty";
import { type ScalarProperty, useScalarEditor } from "../properties/useScalarEditor";
import { ConflictNotice } from "../task-pane/DraftNotices";
import { nextOptionColor } from "./TaskMeta";

/** Width in pixels of a property's column in the List view, tightened to its content type. */
export function propertyColumnPixels(type: PropertyType | string): number {
  switch (type) {
    case "checkbox":
      return 64;
    case "number":
      return 100;
    case "date":
      return 96;
    case "select":
      return 112;
    case "multi_select":
      return 152;
    case "text":
      return 160;
    case "url":
      return 144;
    default:
      return 80;
  }
}

export function propertyColumnAlign(type: PropertyType | string): string {
  switch (type) {
    case "checkbox":
      return "justify-center";
    case "number":
      return "justify-end pr-3 text-right tabular-nums";
    case "date":
      return "justify-start tabular-nums";
    case "multi_select":
      return "justify-start";
    default:
      return "justify-start";
  }
}

function useEditingReporter(onEditingChange?: (open: boolean) => void) {
  const callbackRef = useRef(onEditingChange);
  callbackRef.current = onEditingChange;
  const editingRef = useRef(false);
  const report = useCallback((open: boolean) => {
    if (editingRef.current === open) return;
    editingRef.current = open;
    callbackRef.current?.(open);
  }, []);
  useEffect(
    () => () => {
      if (editingRef.current) callbackRef.current?.(false);
    },
    [],
  );
  return report;
}

export interface ListPropertyCellProps {
  task: Task;
  property: BoardProperty;
  tz: string;
  timeFormat?: TimeFormat;
  /** Notifies the list when an in-cell editor opens or closes, so the row can stay put. */
  onEditingChange?: (open: boolean) => void;
}

type CellActivation = "open" | "toggle";

export function ListPropertyCell({
  task,
  property,
  tz,
  timeFormat = "auto",
  onEditingChange,
}: ListPropertyCellProps) {
  const align = propertyColumnAlign(property.type);
  const [armed, setArmed] = useState(false);
  const [initialOpen, setInitialOpen] = useState(false);
  const [pendingToggle, setPendingToggle] = useState(false);
  const cellRef = useRef<HTMLDivElement>(null);
  const focusTriggerRef = useRef(false);
  const pointerDownRef = useRef(false);
  const lastTouchDownRef = useRef(Number.NEGATIVE_INFINITY);

  const activate = useCallback((action: CellActivation) => {
    focusTriggerRef.current = false;
    if (action === "toggle") setPendingToggle(true);
    else setInitialOpen(true);
    setArmed(true);
  }, []);

  useLayoutEffect(() => {
    if (!armed || !focusTriggerRef.current) return;
    focusTriggerRef.current = false;
    cellRef.current?.querySelector<HTMLElement>("button, input")?.focus({ preventScroll: true });
  }, [armed]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: stops row clicks from opening the task pane
    // biome-ignore lint/a11y/useKeyWithClickEvents: only stops click propagation; the cell handles keys
    <div
      ref={cellRef}
      data-property-id={property.id}
      className="flex h-8 shrink-0 items-center"
      style={{ width: propertyColumnPixels(property.type) }}
      onClick={(event) => event.stopPropagation()}
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch") setArmed(true);
      }}
      onPointerDown={(event) => {
        pointerDownRef.current = true;
        if (event.pointerType === "touch") lastTouchDownRef.current = performance.now();
      }}
      onPointerUp={() => {
        pointerDownRef.current = false;
      }}
      onPointerCancel={() => {
        pointerDownRef.current = false;
      }}
      onFocus={() => {
        if (armed || pointerDownRef.current) return;
        // A touch tap focuses the plain button before its click: let the click open the editor.
        if (performance.now() - lastTouchDownRef.current < 1000) return;
        focusTriggerRef.current = true;
        setArmed(true);
      }}
    >
      {armed ? (
        <PropertyCellContent
          task={task}
          property={property}
          tz={tz}
          timeFormat={timeFormat}
          align={align}
          initialOpen={initialOpen}
          pendingToggle={pendingToggle}
          onPendingToggleDone={() => setPendingToggle(false)}
          onEditingChange={onEditingChange}
        />
      ) : (
        <PlainPropertyCell
          task={task}
          property={property}
          tz={tz}
          timeFormat={timeFormat}
          align={align}
          onActivate={activate}
        />
      )}
    </div>
  );
}

function PropertyCellContent({
  task,
  property,
  tz,
  timeFormat,
  align,
  initialOpen = false,
  pendingToggle = false,
  onPendingToggleDone,
  onEditingChange,
}: {
  task: Task;
  property: BoardProperty;
  tz: string;
  timeFormat: TimeFormat;
  align: string;
  initialOpen?: boolean;
  pendingToggle?: boolean;
  onPendingToggleDone?: () => void;
  onEditingChange?: (open: boolean) => void;
}) {
  switch (property.type) {
    case "checkbox":
      return (
        <CheckboxCell
          task={task}
          property={property}
          align={align}
          initialToggle={pendingToggle}
          onInitialToggleDone={onPendingToggleDone}
        />
      );
    case "text":
    case "number":
      return (
        <ScalarCell
          task={task}
          property={property as ScalarProperty}
          align={align}
          initialEditing={initialOpen}
          onEditingChange={onEditingChange}
        />
      );
    case "url":
      return (
        <UrlCell
          task={task}
          property={property}
          align={align}
          initialEditing={initialOpen}
          onEditingChange={onEditingChange}
        />
      );
    case "select":
      return (
        <SelectCell
          task={task}
          property={property}
          align={align}
          initialOpen={initialOpen}
          onEditingChange={onEditingChange}
        />
      );
    case "multi_select":
      return (
        <MultiSelectCell
          task={task}
          property={property}
          align={align}
          initialOpen={initialOpen}
          onEditingChange={onEditingChange}
        />
      );
    case "date":
      return (
        <DateCell
          task={task}
          property={property}
          tz={tz}
          timeFormat={timeFormat}
          align={align}
          initialOpen={initialOpen}
          onEditingChange={onEditingChange}
        />
      );
    default:
      return null;
  }
}

function PlainPropertyCell({
  task,
  property,
  tz,
  timeFormat,
  align,
  onActivate,
}: {
  task: Task;
  property: BoardProperty;
  tz: string;
  timeFormat: TimeFormat;
  align: string;
  onActivate: (action: CellActivation) => void;
}) {
  const raw = task.properties?.[property.id];
  switch (property.type) {
    case "checkbox": {
      const checked = raw === true;
      return (
        <span className={cn("flex h-8 w-full items-center", align)}>
          {/* biome-ignore lint/a11y/useSemanticElements: a compact checkbox button, matching the checked cell */}
          <button
            type="button"
            role="checkbox"
            aria-checked={checked}
            aria-label={`${property.name}: ${checked ? "checked" : "unchecked"}`}
            onClick={(event) => {
              event.stopPropagation();
              onActivate("toggle");
            }}
            className={cn(
              "flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] border transition-[transform,background-color,border-color] duration-100",
              checked
                ? "border-accent-solid bg-accent-solid text-accent-ink"
                : "border-border-strong bg-surface opacity-40 hover:border-ink-muted hover:opacity-100 focus-visible:opacity-100",
              "active:scale-95",
            )}
          >
            {checked && <Check className="tb-check-pop h-3 w-3 stroke-[2.5]" aria-hidden="true" />}
          </button>
        </span>
      );
    }
    case "text":
    case "number": {
      const display = formatPropertyValue(property, raw as PropertyValue | undefined);
      return (
        <button
          type="button"
          aria-label={`${property.name}: ${display || "empty"}`}
          onClick={(event) => {
            event.stopPropagation();
            onActivate("open");
          }}
          className={triggerClass(align)}
        >
          {display ? (
            <span className={cn("min-w-0 truncate text-ink", property.type === "number" && "tabular-nums")}>
              {display}
            </span>
          ) : (
            <EmptyHint />
          )}
        </button>
      );
    }
    case "url": {
      const value = typeof raw === "string" ? raw : "";
      const parsed = value ? parsePropertyUrl(value) : null;
      const href = parsed?.ok && parsed.value ? parsed.value : null;
      return (
        <div className={cn("group/cell flex w-full min-w-0 items-center gap-1", align)}>
          <button
            type="button"
            aria-label={`${property.name}: ${value || "empty"}`}
            onClick={(event) => {
              event.stopPropagation();
              onActivate("open");
            }}
            className="group/cell h-8 min-w-0 flex-1 cursor-pointer truncate rounded-[var(--radius-sm)] text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
          >
            {value ? <span className="text-accent">{stripUrlScheme(value)}</span> : <EmptyHint />}
          </button>
          {href && (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${property.name} in a new tab`}
              onClick={(event) => event.stopPropagation()}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-ink-muted opacity-0 transition-opacity duration-100 hover:bg-surface-hover hover:text-ink focus-visible:opacity-100 group-hover/cell:opacity-100"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          )}
        </div>
      );
    }
    case "select": {
      const value = typeof raw === "string" && raw !== "" ? raw : undefined;
      const current = value ? property.options.find((option) => option.id === value) : undefined;
      return (
        <button
          type="button"
          aria-label={`${property.name}: ${current?.name ?? "empty"}`}
          onClick={(event) => {
            event.stopPropagation();
            onActivate("open");
          }}
          className={triggerClass(align)}
        >
          {current ? (
            <Badge color={current.color ?? null} className="max-w-full">
              <span className="truncate">{current.name}</span>
            </Badge>
          ) : (
            <EmptyHint />
          )}
        </button>
      );
    }
    case "multi_select": {
      const values = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
      const selected = values
        .map((id) => property.options.find((option) => option.id === id))
        .filter((option): option is PropertyOption => Boolean(option));
      const { shown, hidden } = fittingBadges(selected);
      return (
        <button
          type="button"
          aria-label={`${property.name}: ${
            selected.length ? selected.map((option) => option.name).join(", ") : "empty"
          }`}
          onClick={(event) => {
            event.stopPropagation();
            onActivate("open");
          }}
          className={cn(triggerClass(align), "gap-1 overflow-hidden")}
        >
          {selected.length === 0 ? (
            <EmptyHint />
          ) : (
            <>
              {selected.slice(0, shown).map((option) => (
                <Badge key={option.id} color={option.color ?? null} className="min-w-0 shrink truncate">
                  <span className="truncate">{option.name}</span>
                </Badge>
              ))}
              {hidden > 0 && <span className="shrink-0 text-2xs tabular-nums text-ink-muted">+{hidden}</span>}
            </>
          )}
        </button>
      );
    }
    case "date": {
      const value = typeof raw === "string" && raw !== "" ? raw : "";
      const formatted = value ? (formatDue(value, { tz, timeFormat }) ?? value) : "";
      return (
        <button
          type="button"
          aria-label={`${property.name}: ${formatted || "empty"}`}
          onClick={(event) => {
            event.stopPropagation();
            onActivate("open");
          }}
          className={triggerClass(align)}
        >
          {formatted ? <span className="truncate text-ink tabular-nums">{formatted}</span> : <EmptyHint />}
        </button>
      );
    }
    default:
      return null;
  }
}

function triggerClass(align: string) {
  return cn(
    "group/cell flex h-8 w-full min-w-0 cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] text-left text-sm outline-none",
    "focus-visible:ring-2 focus-visible:ring-accent/30",
    align,
  );
}

function EmptyHint() {
  return (
    <span
      aria-hidden="true"
      className="text-ink-muted opacity-0 group-hover:opacity-100 group-focus/cell:opacity-100"
    >
      –
    </span>
  );
}

function CheckboxCell({
  task,
  property,
  align,
  initialToggle = false,
  onInitialToggleDone,
}: {
  task: Task;
  property: BoardProperty;
  align: string;
  initialToggle?: boolean;
  onInitialToggleDone?: () => void;
}) {
  const save = useSaveProperty(task, property);
  const checked = task.properties?.[property.id] === true;
  const [pending, setPending] = useState(initialToggle);
  useEffect(() => {
    if (!pending) return;
    setPending(false);
    onInitialToggleDone?.();
    void save(!checked);
  }, [pending, checked, onInitialToggleDone, save]);
  const shownChecked = pending ? !checked : checked;
  return (
    <span className={cn("flex h-8 w-full items-center", align)}>
      <Checkbox
        checked={shownChecked}
        onCheckedChange={(next) => void save(next)}
        aria-label={`${property.name}: ${shownChecked ? "checked" : "unchecked"}`}
        className={cn(
          "transition-opacity duration-100",
          !shownChecked && "opacity-40 hover:opacity-100 focus-visible:opacity-100",
        )}
      />
    </span>
  );
}

function ScalarCell({
  task,
  property,
  align,
  initialEditing = false,
  onEditingChange,
}: {
  task: Task;
  property: ScalarProperty;
  align: string;
  initialEditing?: boolean;
  onEditingChange?: (open: boolean) => void;
}) {
  const report = useEditingReporter(onEditingChange);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const raw = task.properties?.[property.id] as PropertyValue | undefined;
  const display = formatPropertyValue(property, raw);
  const scalar = useScalarEditor({
    task,
    property,
    open: initialEditing,
    onOpenChange: report,
    onClosed: () => triggerRef.current?.focus({ preventScroll: true }),
  });
  const { view, inputRef, editing } = scalar;

  if (editing) {
    const theirs = view.theirs;
    const conflict = theirs !== null;
    return (
      <Popover open={conflict}>
        <PopoverAnchor asChild>
          <input
            ref={inputRef}
            type={property.type === "number" ? "number" : "text"}
            step={property.type === "number" ? "any" : undefined}
            maxLength={property.type === "text" ? PROPERTY_TEXT_MAX : undefined}
            aria-label={property.name}
            aria-invalid={scalar.invalid || conflict || undefined}
            title={
              conflict
                ? "Changed elsewhere"
                : scalar.invalid && property.type === "number"
                  ? "Enter a finite number"
                  : undefined
            }
            value={view.text}
            onChange={(event) => scalar.onChange(event.target.value, event.currentTarget.validity.badInput)}
            onBlur={scalar.onBlur}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.stopPropagation();
              scalar.onKeyDown(event);
            }}
            className={cn(
              "h-6 w-full min-w-0 rounded-[var(--radius-sm)] border bg-surface text-sm text-ink outline-none",
              property.type === "number" ? "pr-3 pl-1.5" : "px-1.5",
              scalar.invalid || conflict ? "border-danger focus:border-danger" : "border-accent",
              property.type === "number" &&
                "text-right tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none",
            )}
          />
        </PopoverAnchor>
        {theirs !== null && (
          <PopoverContent
            align="start"
            className="w-64 p-2"
            onOpenAutoFocus={(event) => event.preventDefault()}
          >
            <ConflictNotice
              label={`${property.name} property`}
              theirs={theirs}
              onKeepMine={() => {
                void scalar.keepMine();
                inputRef.current?.focus({ preventScroll: true });
              }}
              onTakeTheirs={() => {
                scalar.takeTheirs();
                inputRef.current?.focus({ preventScroll: true });
              }}
            />
          </PopoverContent>
        )}
      </Popover>
    );
  }

  return (
    <button
      ref={triggerRef}
      type="button"
      aria-label={`${property.name}: ${display || "empty"}`}
      onClick={scalar.open}
      className={triggerClass(align)}
    >
      {display ? (
        <span className={cn("min-w-0 truncate text-ink", property.type === "number" && "tabular-nums")}>
          {display}
        </span>
      ) : (
        <EmptyHint />
      )}
    </button>
  );
}

function UrlCell({
  task,
  property,
  align,
  initialEditing = false,
  onEditingChange,
}: {
  task: Task;
  property: BoardProperty;
  align: string;
  initialEditing?: boolean;
  onEditingChange?: (open: boolean) => void;
}) {
  const report = useEditingReporter(onEditingChange);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const raw = task.properties?.[property.id];
  const value = typeof raw === "string" ? raw : "";
  const scalar = useScalarEditor({
    task,
    property: property as ScalarProperty,
    open: initialEditing,
    onOpenChange: report,
    onClosed: () => triggerRef.current?.focus({ preventScroll: true }),
  });
  const { view, inputRef, editing } = scalar;

  if (editing) {
    const theirs = view.theirs;
    const conflict = theirs !== null;
    return (
      <Popover open={conflict}>
        <PopoverAnchor asChild>
          <input
            ref={inputRef}
            type="url"
            placeholder="https://…"
            maxLength={PROPERTY_TEXT_MAX}
            aria-label={property.name}
            aria-invalid={scalar.invalid || conflict || undefined}
            title={conflict ? "Changed elsewhere" : scalar.invalid ? "Enter an http or https URL" : undefined}
            value={view.text}
            onChange={(event) => scalar.onChange(event.target.value)}
            onBlur={scalar.onBlur}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.stopPropagation();
              scalar.onKeyDown(event);
            }}
            className={cn(
              "h-6 w-full min-w-0 rounded-[var(--radius-sm)] border bg-surface px-1.5 text-sm text-ink outline-none",
              scalar.invalid || conflict ? "border-danger focus:border-danger" : "border-accent",
            )}
          />
        </PopoverAnchor>
        {theirs !== null && (
          <PopoverContent
            align="start"
            className="w-64 p-2"
            onOpenAutoFocus={(event) => event.preventDefault()}
          >
            <ConflictNotice
              label={`${property.name} property`}
              theirs={theirs}
              onKeepMine={() => {
                void scalar.keepMine();
                inputRef.current?.focus({ preventScroll: true });
              }}
              onTakeTheirs={() => {
                scalar.takeTheirs();
                inputRef.current?.focus({ preventScroll: true });
              }}
            />
          </PopoverContent>
        )}
      </Popover>
    );
  }

  const parsed = value ? parsePropertyUrl(value) : null;
  const href = parsed?.ok && parsed.value ? parsed.value : null;
  return (
    <div className={cn("group/cell flex w-full min-w-0 items-center gap-1", align)}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`${property.name}: ${value || "empty"}`}
        onClick={scalar.open}
        className="group/cell h-8 min-w-0 flex-1 cursor-pointer truncate rounded-[var(--radius-sm)] text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
      >
        {value ? <span className="text-accent">{stripUrlScheme(value)}</span> : <EmptyHint />}
      </button>
      {href && (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Open ${property.name} in a new tab`}
          onClick={(event) => event.stopPropagation()}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-ink-muted opacity-0 transition-opacity duration-100 hover:bg-surface-hover hover:text-ink focus-visible:opacity-100 group-hover/cell:opacity-100"
        >
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>
      )}
    </div>
  );
}

function SelectCell({
  task,
  property,
  align,
  initialOpen = false,
  onEditingChange,
}: {
  task: Task;
  property: BoardProperty;
  align: string;
  initialOpen?: boolean;
  onEditingChange?: (open: boolean) => void;
}) {
  const save = useSaveProperty(task, property);
  const report = useEditingReporter(onEditingChange);
  const [open, setOpen] = useState(initialOpen);
  useEffect(() => {
    if (initialOpen) report(true);
  }, [initialOpen, report]);
  const raw = task.properties?.[property.id];
  const value = typeof raw === "string" && raw !== "" ? raw : undefined;
  const current = value ? property.options.find((option) => option.id === value) : undefined;

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        report(next);
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`${property.name}: ${current?.name ?? "empty"}`}
          onClick={(event) => event.stopPropagation()}
          className={triggerClass(align)}
        >
          {current ? (
            <Badge color={current.color ?? null} className="max-w-full">
              <span className="truncate">{current.name}</span>
            </Badge>
          ) : (
            <EmptyHint />
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-44">
        {property.options.map((option) => (
          <DropdownMenuItem key={option.id} onSelect={() => void save(option.id)} className="justify-between">
            <span className="flex min-w-0 items-center gap-2">
              <OptionDot color={option.color} className="h-1.5 w-1.5" />
              <span className="truncate">{option.name}</span>
            </span>
            {option.id === value && <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />}
          </DropdownMenuItem>
        ))}
        {value !== undefined && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void save(null)}>Clear</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

let measureCanvas: HTMLCanvasElement | null = null;

function measureOptionText(text: string): number {
  if (typeof document === "undefined") return text.length * 6;
  measureCanvas ??= document.createElement("canvas");
  const ctx = measureCanvas.getContext("2d");
  if (!ctx) return text.length * 6;
  ctx.font = "500 11px Inter, system-ui, sans-serif";
  return ctx.measureText(text).width;
}

const MULTI_MAX_WIDTH = 148;

function fittingBadges(options: PropertyOption[]): { shown: number; hidden: number } {
  const widths = options.map((option) => measureOptionText(option.name) + 24);
  const gap = 4;
  const total = widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, options.length - 1);
  if (total <= MULTI_MAX_WIDTH) return { shown: options.length, hidden: 0 };
  for (let count = options.length - 1; count >= 1; count -= 1) {
    const hidden = options.length - count;
    const counterWidth = measureOptionText(`+${hidden}`) + 2;
    const badgesWidth =
      widths.slice(0, count).reduce((sum, width) => sum + width, 0) + gap * (count - 1) + gap;
    if (badgesWidth + counterWidth <= MULTI_MAX_WIDTH) return { shown: count, hidden };
  }
  return { shown: 1, hidden: options.length - 1 };
}

function MultiSelectCell({
  task,
  property,
  align,
  initialOpen = false,
  onEditingChange,
}: {
  task: Task;
  property: BoardProperty;
  align: string;
  initialOpen?: boolean;
  onEditingChange?: (open: boolean) => void;
}) {
  const save = useSaveProperty(task, property);
  const updateProperty = useUpdateProperty();
  const qc = useQueryClient();
  const { toast } = useToast();
  const report = useEditingReporter(onEditingChange);
  const [open, setOpen] = useState(initialOpen);
  useEffect(() => {
    if (initialOpen) report(true);
  }, [initialOpen, report]);
  const [query, setQuery] = useState("");

  const raw = task.properties?.[property.id];
  const values = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
  const selected = values
    .map((id) => property.options.find((option) => option.id === id))
    .filter((option): option is PropertyOption => Boolean(option));
  const { shown, hidden } = fittingBadges(selected);

  const trimmedQuery = query.trim();
  const filtered = trimmedQuery
    ? property.options.filter((option) => option.name.toLowerCase().includes(trimmedQuery.toLowerCase()))
    : property.options;
  const exactExists = Boolean(
    trimmedQuery &&
      property.options.some((option) => option.name.toLowerCase() === trimmedQuery.toLowerCase()),
  );

  const readValues = () => {
    const latest = findTaskInCaches(qc, task.id) ?? task;
    const latestRaw = latest.properties?.[property.id];
    return Array.isArray(latestRaw)
      ? latestRaw.filter((item): item is string => typeof item === "string")
      : values;
  };

  const toggle = (id: string) => {
    const current = readValues();
    const next = current.includes(id) ? current.filter((value) => value !== id) : [...current, id];
    void save(next.length ? next : null);
  };

  const createOption = async () => {
    const name = trimmedQuery;
    if (!name || exactExists || property.options.length >= PROPERTY_OPTIONS_MAX) return;
    try {
      const latest = (await fetchFreshProperty(qc, property)) ?? property;
      if (
        latest.options.length >= PROPERTY_OPTIONS_MAX ||
        latest.options.some((option) => option.name.toLowerCase() === name.toLowerCase())
      ) {
        return;
      }
      const updated = await updateProperty.mutateAsync({
        id: property.id,
        boardId: property.boardId,
        patch: {
          options: [
            ...latest.options.map((option) => ({
              id: option.id,
              name: option.name,
              color: option.color,
            })),
            { name, color: nextOptionColor(latest.options) },
          ],
        },
      });
      const created =
        updated.options.find((option) => option.name.toLowerCase() === name.toLowerCase()) ??
        updated.options.at(-1);
      if (created) {
        const current = readValues();
        await save(current.includes(created.id) ? current : [...current, created.id]);
        setQuery("");
      }
    } catch (err) {
      toast({
        title: `Could not add an option to ${property.name}`,
        description: errorMessage(err, "Failed to save the option."),
        variant: "danger",
        group: {
          key: "failed:property-option",
          title: (count) => `Could not add ${count} options`,
        },
      });
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        report(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${property.name}: ${
            selected.length ? selected.map((option) => option.name).join(", ") : "empty"
          }`}
          onClick={(event) => event.stopPropagation()}
          className={cn(triggerClass(align), "gap-1 overflow-hidden")}
        >
          {selected.length === 0 ? (
            <EmptyHint />
          ) : (
            <>
              {selected.slice(0, shown).map((option) => (
                <Badge key={option.id} color={option.color ?? null} className="min-w-0 shrink truncate">
                  <span className="truncate">{option.name}</span>
                </Badge>
              ))}
              {hidden > 0 && <span className="shrink-0 text-2xs tabular-nums text-ink-muted">+{hidden}</span>}
            </>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-52 space-y-2 p-2">
        <Input
          placeholder="Filter or add option…"
          autoFocus
          maxLength={100}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={`Filter options for ${property.name}`}
          className="h-7 text-sm"
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
              setQuery("");
              report(false);
              return;
            }
            if (event.key === "Enter" && trimmedQuery && !exactExists) {
              event.preventDefault();
              void createOption();
            }
          }}
        />
        <PopoverList>
          {filtered.length === 0 && !trimmedQuery && (
            <p className="px-2 py-2 text-xs text-ink-muted">No options yet.</p>
          )}
          {filtered.map((option) => {
            const checked = values.includes(option.id);
            return (
              // biome-ignore lint/a11y/useSemanticElements: a compact checkable row, like the task pane's
              <button
                key={option.id}
                type="button"
                role="checkbox"
                aria-checked={checked}
                onClick={() => toggle(option.id)}
                className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-sm text-ink hover:bg-surface-hover"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex h-4 w-4 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border",
                    checked
                      ? "border-accent-solid bg-accent-solid text-accent-ink"
                      : "border-border-strong bg-surface",
                  )}
                >
                  {checked && <Check className="h-3 w-3 stroke-[2.5]" />}
                </span>
                <OptionDot color={option.color} className="h-1.5 w-1.5" />
                <span className="truncate">{option.name}</span>
              </button>
            );
          })}
          {trimmedQuery && !exactExists && property.options.length < PROPERTY_OPTIONS_MAX && (
            <button
              type="button"
              onClick={() => void createOption()}
              disabled={updateProperty.isPending}
              className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-sm text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="truncate">Create "{trimmedQuery}"</span>
            </button>
          )}
        </PopoverList>
      </PopoverContent>
    </Popover>
  );
}

function DateCell({
  task,
  property,
  tz,
  timeFormat,
  align,
  initialOpen = false,
  onEditingChange,
}: {
  task: Task;
  property: BoardProperty;
  tz: string;
  timeFormat: TimeFormat;
  align: string;
  initialOpen?: boolean;
  onEditingChange?: (open: boolean) => void;
}) {
  const save = useSaveProperty(task, property);
  const report = useEditingReporter(onEditingChange);
  const [open, setOpen] = useState(initialOpen);
  useEffect(() => {
    if (initialOpen) report(true);
  }, [initialOpen, report]);
  const raw = task.properties?.[property.id];
  const value = typeof raw === "string" && raw !== "" ? raw : "";
  const formatted = value ? (formatDue(value, { tz, timeFormat }) ?? value) : "";
  const today = dayKey(new Date(), safeTimezone(tz));

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        report(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${property.name}: ${formatted || "empty"}`}
          onClick={(event) => event.stopPropagation()}
          className={triggerClass(align)}
        >
          {formatted ? <span className="truncate text-ink tabular-nums">{formatted}</span> : <EmptyHint />}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="p-3">
        <DayPicker
          label={property.name}
          value={isDateString(value) ? value : null}
          today={today}
          onPick={(day) => {
            if (day !== value) void save(day);
            setOpen(false);
            report(false);
          }}
        />
        {value && (
          <div className="mt-1 flex justify-end">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                void save(null);
                setOpen(false);
                report(false);
              }}
            >
              Clear
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
