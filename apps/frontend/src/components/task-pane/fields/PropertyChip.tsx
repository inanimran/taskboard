import { useQueryClient } from "@tanstack/react-query";
import type { BoardProperty, PropertyOption, Task } from "@taskboard/client";
import { PROPERTY_OPTIONS_MAX, PROPERTY_TEXT_MAX } from "@taskboard/core/browser";
import { Check, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { errorMessage } from "../../../api/client";
import { useUpdateProperty } from "../../../api/hooks";
import { fetchFreshProperty, parsePropertyUrl, stripUrlScheme } from "../../../api/hooks/properties";
import { findTaskInCaches } from "../../../api/hooks/taskCaches";
import { cn } from "../../../lib/cn";
import { dayKey, formatDue, isDateString, safeTimezone, type TimeFormat } from "../../../lib/date";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Popover,
  PopoverContent,
  PopoverList,
  PopoverTrigger,
  useToast,
} from "../../../ui";
import { nextOptionColor } from "../../board/TaskMeta";
import { DayPicker } from "../../DayPicker";
import { OptionDot } from "../../properties/OptionDot";
import { useSaveProperty } from "../../properties/useSaveProperty";
import { type ScalarProperty, useScalarEditor } from "../../properties/useScalarEditor";
import { ConflictNotice, SaveError } from "../DraftNotices";
import { useTaskGone } from "../taskGone";
import { type ChipMenuProps, FIELD_BLOCK_TRIGGER_CLS, FIELD_LABEL_BUTTON_CLS, PropertyRow } from "./Chip";

export interface PropertyChipProps extends ChipMenuProps {
  task: Task;
  property: BoardProperty;
  tz: string;
  timeFormat?: TimeFormat;
}

/** Whether a property has something to show. An unticked checkbox does; a missing one doesn't. */
export function hasPropertyValue(value: unknown): boolean {
  return value !== null && value !== undefined && value !== "" && !(Array.isArray(value) && !value.length);
}

export function PropertyChip({ tz, ...props }: PropertyChipProps) {
  switch (props.property.type) {
    case "text":
    case "number":
    case "url":
      return <ScalarChip {...props} />;
    case "select":
      return <SelectChip {...props} />;
    case "multi_select":
      return <MultiSelectChip {...props} />;
    case "date":
      return <DateChip {...props} tz={tz} />;
    case "checkbox":
      return <CheckboxChip {...props} />;
    default:
      return null;
  }
}

type EditorProps = Omit<PropertyChipProps, "tz">;

function ScalarChip(props: EditorProps) {
  const { property } = props;
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const scalar = useScalarEditor({
    ...props,
    property: property as ScalarProperty,
    inPane: true,
    onClosed: () => triggerRef.current?.focus({ preventScroll: true }),
  });
  const { view, inputRef, editing } = scalar;
  const isNumber = property.type === "number";
  const isUrl = property.type === "url";

  if (editing) {
    return (
      <div className="space-y-1">
        {view.theirs !== null && (
          <ConflictNotice
            label={`${property.name} property`}
            theirs={view.theirs}
            onKeepMine={() => void scalar.keepMine()}
            onTakeTheirs={scalar.takeTheirs}
          />
        )}
        <PropertyRow label={property.name}>
          <input
            ref={inputRef}
            type={isNumber ? "number" : isUrl ? "url" : "text"}
            step={isNumber ? "any" : undefined}
            maxLength={isNumber ? undefined : PROPERTY_TEXT_MAX}
            placeholder={isUrl ? "https://…" : undefined}
            aria-label={property.name}
            aria-invalid={scalar.invalid || undefined}
            value={view.text}
            onChange={(event) => scalar.onChange(event.target.value, event.currentTarget.validity.badInput)}
            onBlur={scalar.onBlur}
            onKeyDown={scalar.onKeyDown}
            className={cn(
              "-mx-1.5 block h-6 w-[calc(100%+12px)] rounded-[var(--radius-md)] bg-transparent px-1.5 text-xs text-ink outline-none placeholder:text-ink-muted pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:text-[length:var(--tb-text-input)]",
              scalar.invalid ? "shadow-[0_0_0_1px_var(--tb-danger)]" : "shadow-[0_0_0_1px_var(--tb-accent)]",
              isNumber &&
                "tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none",
            )}
          />
          {isUrl && scalar.invalid && (
            <p role="alert" className="mt-1 text-2xs text-danger">
              Enter an http or https URL
            </p>
          )}
          {view.error && (
            <div className="mt-1">
              <SaveError message={view.error} onRetry={() => void scalar.commit()} />
            </div>
          )}
        </PropertyRow>
      </div>
    );
  }

  const text = view.text.trim();
  const url = isUrl && text ? parsePropertyUrl(text) : null;
  const href = url?.ok ? url.value : null;

  // A link opens on click, so its name in the left column is what edits it.
  if (href) {
    return (
      <PropertyRow
        labelSlot={
          <div className="min-w-0">
            <button
              ref={triggerRef}
              type="button"
              disabled={scalar.gone}
              aria-label={`Edit ${property.name}`}
              title={`Edit ${property.name}`}
              onClick={scalar.open}
              className={FIELD_LABEL_BUTTON_CLS}
            >
              <span className="truncate">{property.name}</span>
            </button>
          </div>
        }
      >
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          title={href}
          className="inline-flex h-6 max-w-full items-center text-xs text-accent hover:underline pointer-coarse:h-auto pointer-coarse:min-h-[var(--tb-row-h)] pointer-coarse:text-[length:var(--tb-text-body)]"
        >
          <span className="truncate">{stripUrlScheme(text)}</span>
        </a>
      </PropertyRow>
    );
  }

  return (
    <PropertyRow label={property.name}>
      <button
        ref={triggerRef}
        type="button"
        disabled={scalar.gone}
        aria-label={`${property.name}: ${text || "Empty"}`}
        title={text.length > 32 ? text : undefined}
        onClick={scalar.open}
        className={FIELD_BLOCK_TRIGGER_CLS}
      >
        {text ? (
          <span className={cn("min-w-0 truncate", isNumber && "tabular-nums")}>{text}</span>
        ) : (
          <span className="text-ink-muted">Empty</span>
        )}
      </button>
    </PropertyRow>
  );
}

function SelectChip({ task, property, open, onOpenChange }: EditorProps) {
  const save = useSaveProperty(task, property);
  const gone = useTaskGone();
  const raw = task.properties?.[property.id];
  const value = typeof raw === "string" && raw !== "" ? raw : undefined;
  const current = value ? property.options.find((option) => option.id === value) : undefined;

  return (
    <PropertyRow label={property.name}>
      <DropdownMenu open={open} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={gone}
            aria-label={`${property.name}: ${current?.name ?? "Empty"}`}
            className={FIELD_BLOCK_TRIGGER_CLS}
          >
            {current ? (
              <span className="truncate">{current.name}</span>
            ) : (
              <span className="text-ink-muted">Empty</span>
            )}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          {property.options.map((option) => (
            <DropdownMenuItem
              key={option.id}
              onSelect={() => void save(option.id)}
              className="justify-between"
            >
              <span className="flex min-w-0 items-center gap-2">
                <OptionDot color={option.color} />
                <span className="truncate">{option.name}</span>
              </span>
              {option.id === value && (
                <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-label="Current" />
              )}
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
    </PropertyRow>
  );
}

function MultiSelectChip({ task, property, open, onOpenChange: setOpen }: EditorProps) {
  const save = useSaveProperty(task, property);
  const gone = useTaskGone();
  const updateProperty = useUpdateProperty();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [query, setQuery] = useState("");

  const raw = task.properties?.[property.id];
  const values = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
  const selected = values
    .map((id) => property.options.find((option) => option.id === id))
    .filter((option): option is PropertyOption => Boolean(option));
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
    <PropertyRow label={property.name}>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={gone}
            aria-label={`${property.name}: ${selected.map((option) => option.name).join(", ") || "Empty"}`}
            className={FIELD_BLOCK_TRIGGER_CLS}
          >
            {selected.length > 0 ? (
              <span className="min-w-0 break-words">{selected.map((option) => option.name).join(", ")}</span>
            ) : (
              <span className="text-ink-muted">Empty</span>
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
                // biome-ignore lint/a11y/useSemanticElements: a checkbox input can't hold the row's colour dot
                <button
                  key={option.id}
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  onClick={() => toggle(option.id)}
                  className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-sm text-ink hover:bg-surface-hover pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-2.5 pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]"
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
                  <OptionDot color={option.color} />
                  <span className="truncate">{option.name}</span>
                </button>
              );
            })}
            {trimmedQuery && !exactExists && property.options.length < PROPERTY_OPTIONS_MAX && (
              <button
                type="button"
                onClick={() => void createOption()}
                disabled={updateProperty.isPending}
                className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-sm text-ink hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-2.5 pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="truncate">Create "{trimmedQuery}"</span>
              </button>
            )}
          </PopoverList>
        </PopoverContent>
      </Popover>
    </PropertyRow>
  );
}

function DateChip({
  task,
  property,
  tz,
  timeFormat = "auto",
  open,
  onOpenChange: setOpen,
}: PropertyChipProps) {
  const save = useSaveProperty(task, property);
  const gone = useTaskGone();
  const raw = task.properties?.[property.id];
  const value = typeof raw === "string" && raw !== "" ? raw : "";
  const formatted = value ? (formatDue(value, { tz, timeFormat }) ?? value) : "";
  const today = dayKey(new Date(), safeTimezone(tz));

  return (
    <PropertyRow label={property.name}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={gone}
            aria-label={`${property.name}: ${formatted || "Empty"}`}
            className={FIELD_BLOCK_TRIGGER_CLS}
          >
            {formatted ? (
              <span className="truncate tabular-nums">{formatted}</span>
            ) : (
              <span className="text-ink-muted">Empty</span>
            )}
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
                }}
              >
                Clear
              </Button>
            </div>
          )}
        </PopoverContent>
      </Popover>
    </PropertyRow>
  );
}

function CheckboxChip({ task, property }: EditorProps) {
  const save = useSaveProperty(task, property);
  const gone = useTaskGone();
  const checked = task.properties?.[property.id] === true;
  return (
    <PropertyRow label={property.name}>
      {/* biome-ignore lint/a11y/useSemanticElements: the whole value cell toggles the checkbox */}
      <button
        type="button"
        role="checkbox"
        disabled={gone}
        aria-checked={checked}
        aria-label={property.name}
        onClick={() => void save(!checked)}
        className={FIELD_BLOCK_TRIGGER_CLS}
      >
        <span
          aria-hidden="true"
          className={cn(
            "flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[var(--radius-sm)] border pointer-coarse:h-5 pointer-coarse:w-5",
            checked ? "border-accent-solid bg-accent-solid text-accent-ink" : "border-border-strong",
          )}
        >
          {checked && <Check className="h-2.5 w-2.5 stroke-[3]" />}
        </span>
      </button>
    </PropertyRow>
  );
}
