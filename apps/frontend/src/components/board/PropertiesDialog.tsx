import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useQueryClient } from "@tanstack/react-query";
import type { BoardProperty, PropertyOption, PropertyPatch, PropertyType } from "@taskboard/client";
import { BOARD_PROPERTIES_MAX, PROPERTY_NAME_MAX, PROPERTY_OPTIONS_MAX } from "@taskboard/core/browser";
import { ArrowDown, ArrowUp, ChevronRight, Eye, EyeOff, GripVertical, Trash2, X } from "lucide-react";
import { type FormEvent, type KeyboardEvent, type RefObject, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../api/client";
import { useBoard } from "../../api/hooks";
import {
  fetchFreshProperty,
  PROPERTY_TYPE_META,
  PROPERTY_TYPE_OPTIONS,
  propertyTypeLabel,
  useBoardProperties,
  useCreateProperty,
  useDeleteProperty,
  useReorderProperties,
  useUpdateProperty,
} from "../../api/hooks/properties";
import { queryKeys } from "../../api/keys";
import { cn } from "../../lib/cn";
import { TINT_MS } from "../../lib/motion";
import { useTypedText } from "../../lib/unsavedTexts";
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  Tooltip,
  useToast,
} from "../../ui";
import { ColorSwatches, nextOptionColor } from "./TaskMeta";

export interface PropertiesDialogProps {
  boardId: string;
  boardName?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function PropertiesDialog({ boardId, boardName, open, onOpenChange }: PropertiesDialogProps) {
  const { data: properties = [] } = useBoardProperties(boardId);
  const { data: board } = useBoard(boardId);
  const name = boardName ?? board?.name ?? "Board";
  const newPropertyInputRef = useRef<HTMLInputElement>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        tabIndex={-1}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (window.matchMedia("(pointer: coarse)").matches) {
            if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
          } else {
            newPropertyInputRef.current?.focus();
          }
        }}
        className="max-w-lg!"
        bodyClassName="pl-7 pr-5 py-4"
      >
        <DialogHeader className="mb-3">
          <DialogTitle>Board properties</DialogTitle>
          <DialogDescription className="text-xs">
            <span className="text-ink-muted">
              {name} · {properties.length}/{BOARD_PROPERTIES_MAX} properties
            </span>
          </DialogDescription>
        </DialogHeader>
        <PropertiesDialogBody
          boardId={boardId}
          properties={properties}
          newPropertyInputRef={newPropertyInputRef}
        />
      </DialogContent>
    </Dialog>
  );
}

function PropertiesDialogBody({
  boardId,
  properties,
  newPropertyInputRef,
}: {
  boardId: string;
  properties: BoardProperty[];
  newPropertyInputRef: RefObject<HTMLInputElement | null>;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const setExpandedFor = (id: string, next: boolean) => {
    setExpanded((prev) => {
      const copy = new Set(prev);
      if (next) copy.add(id);
      else copy.delete(id);
      return copy;
    });
  };

  return (
    <>
      <PropertyManagerList
        boardId={boardId}
        properties={properties}
        expanded={expanded}
        onExpandChange={setExpandedFor}
      />
      <AddPropertyForm
        boardId={boardId}
        count={properties.length}
        inputRef={newPropertyInputRef}
        onCreated={(created) => {
          if (created.type === "select" || created.type === "multi_select") {
            setExpandedFor(created.id, true);
          }
        }}
      />
    </>
  );
}

function PropertyManagerList({
  boardId,
  properties,
  expanded,
  onExpandChange,
}: {
  boardId: string;
  properties: BoardProperty[];
  expanded: Set<string>;
  onExpandChange: (id: string, next: boolean) => void;
}) {
  const reorder = useReorderProperties(boardId);
  const { toast } = useToast();
  const [settledId, setSettledId] = useState<string | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  useEffect(
    () => () => {
      window.clearTimeout(timerRef.current);
    },
    [],
  );

  const onDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const ids = properties.map((property) => property.id);
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    const next = arrayMove(ids, from, to);
    reorder.mutate(next, {
      onError: (err) =>
        toast({
          title: "Could not reorder properties",
          description: errorMessage(err, err instanceof Error ? err.message : "Failed to save the order."),
          variant: "danger",
          group: {
            key: "failed:property",
            title: (count) => `Could not update ${count} properties`,
          },
        }),
    });
    setSettledId(String(active.id));
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setSettledId(null), TINT_MS);
  };

  if (properties.length === 0) {
    return (
      <p className="py-4 text-center text-xs text-ink-muted">
        No properties yet. Add one below to track custom fields on this board.
      </p>
    );
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext
        items={properties.map((property) => property.id)}
        strategy={verticalListSortingStrategy}
      >
        <div className="space-y-0.5">
          {properties.map((property) => (
            <PropertyManagerRow
              key={property.id}
              boardId={boardId}
              property={property}
              expanded={expanded.has(property.id)}
              onExpandChange={(next) => onExpandChange(property.id, next)}
              settled={settledId === property.id}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}

function usePropertyPatch(property: BoardProperty) {
  const update = useUpdateProperty();
  const { toast } = useToast();
  const patch = async (value: PropertyPatch, title: string): Promise<boolean> => {
    try {
      await update.mutateAsync({ id: property.id, boardId: property.boardId, patch: value });
      return true;
    } catch (err) {
      toast({
        title,
        description: errorMessage(err, err instanceof Error ? err.message : "Failed to save the property."),
        variant: "danger",
        group: {
          key: "failed:property",
          title: (count) => `Could not update ${count} properties`,
        },
      });
      return false;
    }
  };
  return { patch, pending: update.isPending };
}

function PropertyManagerRow({
  boardId,
  property,
  expanded,
  onExpandChange,
  settled,
}: {
  boardId: string;
  property: BoardProperty;
  expanded: boolean;
  onExpandChange: (next: boolean) => void;
  settled: boolean;
}) {
  const qc = useQueryClient();
  const { patch } = usePropertyPatch(property);
  const remove = useDeleteProperty();
  const { toast } = useToast();
  const [confirming, setConfirming] = useState(false);
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: property.id });
  const Icon = PROPERTY_TYPE_META[property.type as PropertyType]?.icon ?? PROPERTY_TYPE_META.text.icon;
  const hasOptions = property.type === "select" || property.type === "multi_select";
  const readLatest = () =>
    qc
      .getQueryData<BoardProperty[]>(queryKeys.properties(boardId))
      ?.find((item) => item.id === property.id) ?? property;

  const doDelete = async () => {
    try {
      await remove.mutateAsync({ id: property.id, boardId: property.boardId });
    } catch (err) {
      setConfirming(false);
      toast({
        title: `Could not delete ${property.name}`,
        description: errorMessage(err, err instanceof Error ? err.message : "Failed to delete the property."),
        variant: "danger",
        group: {
          key: "failed:property",
          title: (count) => `Could not update ${count} properties`,
        },
      });
    }
  };

  const onConfirmKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setConfirming(false);
    }
  };

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn(
        "relative rounded-[var(--radius-md)]",
        isDragging && "opacity-40",
        settled && "tb-row-settled",
      )}
    >
      <div className="group relative flex min-h-8 items-center gap-1.5 rounded-[var(--radius-md)] py-1 pl-0 pr-1 hover:bg-surface-hover/50">
        <button
          ref={setActivatorNodeRef}
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Reorder ${property.name}`}
          className="absolute -left-6 top-1/2 flex h-6 w-6 -translate-y-1/2 cursor-grab touch-none items-center justify-center rounded-[var(--radius-sm)] text-ink-muted opacity-0 outline-none hover:bg-surface-hover focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset group-hover:opacity-70 active:cursor-grabbing"
        >
          <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <Icon className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
        <InlineNameInput
          serverValue={property.name}
          maxLength={PROPERTY_NAME_MAX}
          ariaLabel={`Property name: ${property.name}`}
          onSave={(text) => patch({ name: text }, "Could not rename the property")}
          className="h-7 min-w-0 flex-1 rounded-[var(--radius-sm)] border border-transparent bg-transparent px-1.5 text-sm text-ink outline-none hover:border-border focus:border-accent focus:bg-surface pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:text-[length:var(--tb-text-input)]"
        />
        <span className="shrink-0 px-1.5 text-2xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
          {propertyTypeLabel(property.type)}
        </span>
        <Tooltip content={property.showInList ? "Shown in List" : "Hidden in List"}>
          <button
            type="button"
            aria-label={property.showInList ? "Shown in List" : "Hidden in List"}
            aria-pressed={property.showInList}
            onClick={() => void patch({ showInList: !property.showInList }, "Could not update the property")}
            className={cn(
              "flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]",
              property.showInList ? "bg-accent-soft text-accent" : "text-ink-muted hover:bg-surface-hover",
            )}
          >
            {property.showInList ? (
              <Eye
                className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
                aria-hidden="true"
              />
            ) : (
              <EyeOff
                className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
                aria-hidden="true"
              />
            )}
          </button>
        </Tooltip>
        {hasOptions ? (
          <button
            type="button"
            aria-label={`${expanded ? "Hide" : "Show"} options for ${property.name}`}
            aria-expanded={expanded}
            onClick={() => onExpandChange(!expanded)}
            className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-ink-muted hover:bg-surface-hover hover:text-ink pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]"
          >
            <ChevronRight
              className={cn(
                "h-3.5 w-3.5 transition-transform duration-120 ease-out pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]",
                expanded && "rotate-90",
              )}
              aria-hidden="true"
            />
          </button>
        ) : (
          <span className="h-6 w-6 shrink-0 pointer-coarse:hidden" aria-hidden="true" />
        )}
        {confirming ? (
          <Button
            autoFocus
            size="sm"
            variant="danger"
            className="h-6 px-2 text-xs"
            onBlur={() => setConfirming(false)}
            onClick={() => void doDelete()}
            onKeyDown={onConfirmKeyDown}
          >
            Delete
          </Button>
        ) : (
          <button
            type="button"
            aria-label={`Delete ${property.name}`}
            onClick={() => setConfirming(true)}
            className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-ink-muted hover:bg-danger-soft hover:text-danger pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]"
          >
            <Trash2
              className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
              aria-hidden="true"
            />
          </button>
        )}
      </div>
      {expanded && hasOptions && (
        <PropertyOptionsEditor property={property} patch={patch} readLatest={readLatest} />
      )}
    </div>
  );
}

function InlineNameInput({
  serverValue,
  maxLength,
  ariaLabel,
  onSave,
  className,
}: {
  serverValue: string;
  maxLength?: number;
  ariaLabel: string;
  onSave: (text: string) => Promise<boolean>;
  className?: string;
}) {
  const [value, setValue] = useState(serverValue);
  useTypedText(ariaLabel, value === serverValue ? "" : value);
  const valueRef = useRef(serverValue);
  const baseRef = useRef(serverValue);
  const skipBlurRef = useRef(false);

  const setLocal = (next: string) => {
    valueRef.current = next;
    setValue(next);
  };

  useEffect(() => {
    const base = baseRef.current;
    if (serverValue === base) return;
    if (valueRef.current.trim() === base.trim()) {
      baseRef.current = serverValue;
      valueRef.current = serverValue;
      setValue(serverValue);
    }
  }, [serverValue]);

  const commit = async () => {
    const text = value.trim();
    if (!text) {
      setLocal(serverValue);
      baseRef.current = serverValue;
      return;
    }
    if (text === serverValue) {
      setLocal(text);
      return;
    }
    const ok = await onSave(text);
    if (ok) {
      baseRef.current = text;
      setLocal(text);
    } else {
      baseRef.current = serverValue;
      setLocal(serverValue);
    }
  };

  return (
    <input
      value={value}
      maxLength={maxLength}
      aria-label={ariaLabel}
      onChange={(event) => setLocal(event.target.value)}
      onBlur={() => {
        if (skipBlurRef.current) {
          skipBlurRef.current = false;
          return;
        }
        void commit();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          skipBlurRef.current = true;
          baseRef.current = serverValue;
          setLocal(serverValue);
          event.currentTarget.blur();
        }
      }}
      className={cn("text-ink outline-none", className)}
    />
  );
}

type OptionInputLike = { id?: string; name: string; color?: string | null };

function PropertyOptionsEditor({
  property,
  patch,
  readLatest,
}: {
  property: BoardProperty;
  patch: (value: PropertyPatch, title: string) => Promise<boolean>;
  readLatest: () => BoardProperty;
}) {
  const qc = useQueryClient();
  const [newOption, setNewOption] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  const toOptionInput = (option: OptionInputLike) => ({
    ...(option.id !== undefined && !option.id.startsWith("temp-option-") ? { id: option.id } : {}),
    name: option.name,
    color: option.color ?? null,
  });

  const freshOptions = async (): Promise<PropertyOption[]> => {
    try {
      const latest = await fetchFreshProperty(qc, property);
      if (latest) return latest.options;
    } catch {
      // Fall back to the cached copy when the fresh read fails; the save reports any error.
    }
    return readLatest().options;
  };

  const enqueue = (task: () => Promise<boolean>): Promise<boolean> => {
    const run = queueRef.current.then(task);
    queueRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const saveOptions = (
    build: (current: PropertyOption[]) => OptionInputLike[],
    title: string,
  ): Promise<boolean> =>
    enqueue(async () => {
      const current = await freshOptions();
      return patch({ options: build(current).map(toOptionInput) }, title);
    });

  const atMax = property.options.length >= PROPERTY_OPTIONS_MAX;
  useTypedText(`New option of ${property.name}`, newOption);
  const trimmedNew = newOption.trim();

  const addOption = () => {
    if (atMax || !trimmedNew) return;
    const name = trimmedNew;
    setNewOption("");
    void enqueue(async () => {
      const current = await freshOptions();
      if (current.length >= PROPERTY_OPTIONS_MAX) return false;
      const ok = await patch(
        { options: [...current.map(toOptionInput), { name, color: nextOptionColor(current) }] },
        "Could not add the option",
      );
      if (!ok) setNewOption((currentInput) => (currentInput === "" ? name : currentInput));
      inputRef.current?.focus();
      return ok;
    });
  };

  return (
    <div className="space-y-1.5 py-1.5 pl-8 pr-2">
      {property.options.map((option, index) => (
        <OptionRow
          key={option.id}
          option={option}
          index={index}
          options={property.options}
          saveOptions={saveOptions}
        />
      ))}
      <div className="flex items-center gap-1.5 max-sm:flex-col max-sm:items-stretch max-sm:gap-2">
        <Input
          ref={inputRef}
          value={newOption}
          onChange={(event) => setNewOption(event.target.value)}
          placeholder={atMax ? "Maximum 50 options" : "Add option…"}
          aria-label={`Add option to ${property.name}`}
          maxLength={100}
          disabled={atMax}
          className="h-7 flex-1 text-sm max-sm:flex-none"
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") {
              event.preventDefault();
              addOption();
            }
          }}
        />
        <Button
          size="md"
          variant="secondary"
          disabled={atMax || !trimmedNew}
          onClick={addOption}
          className="max-sm:w-full"
        >
          Add
        </Button>
      </div>
    </div>
  );
}

function OptionRow({
  option,
  index,
  options,
  saveOptions,
}: {
  option: PropertyOption;
  index: number;
  options: PropertyOption[];
  saveOptions: (build: (current: PropertyOption[]) => OptionInputLike[], title: string) => Promise<boolean>;
}) {
  const [picking, setPicking] = useState(false);
  const resolvedIdRef = useRef(option.id);

  // A row clicked before its optimistic add settles still names a temp id; match its option by name
  // once, then remember the server id for later queued edits in the same row.
  const targetId = (current: PropertyOption[]) => {
    const preferred = resolvedIdRef.current;
    if (current.some((item) => item.id === preferred)) return preferred;
    if (preferred.startsWith("temp-option-")) {
      const byName = current.find((item) => item.name === option.name);
      if (byName) {
        resolvedIdRef.current = byName.id;
        return byName.id;
      }
    }
    return preferred;
  };

  const rename = (text: string) =>
    saveOptions((current) => {
      const id = targetId(current);
      return current.map((item) =>
        item.id === id
          ? { id: item.id, name: text, color: item.color }
          : { id: item.id, name: item.name, color: item.color },
      );
    }, "Could not rename the option");

  const recolor = (color: string | null) => {
    setPicking(false);
    void saveOptions((current) => {
      const id = targetId(current);
      return current.map((item) =>
        item.id === id
          ? { id: item.id, name: item.name, color }
          : { id: item.id, name: item.name, color: item.color },
      );
    }, "Could not recolor the option");
  };

  const move = (delta: number) => {
    void saveOptions((current) => {
      const id = targetId(current);
      const from = current.findIndex((item) => item.id === id);
      const to = from + delta;
      if (from < 0 || to < 0 || to >= current.length) return current;
      const next = [...current];
      const [moved] = next.splice(from, 1);
      if (!moved) return current;
      next.splice(to, 0, moved);
      return next;
    }, "Could not reorder options");
  };

  const remove = () => {
    void saveOptions((current) => {
      const id = targetId(current);
      return current.filter((item) => item.id !== id);
    }, "Could not remove the option");
  };

  return (
    <div className="group/opt flex h-7 items-center gap-1.5 pointer-coarse:h-[var(--tb-control-h)]">
      <Popover open={picking} onOpenChange={setPicking}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Color of ${option.name}`}
            aria-expanded={picking}
            className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] hover:bg-surface-hover pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]"
          >
            <span
              aria-hidden="true"
              className="h-3 w-3 rounded-full bg-ink-muted pointer-coarse:h-4 pointer-coarse:w-4"
              style={option.color ? { backgroundColor: option.color } : undefined}
            />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-36 p-2 pointer-coarse:w-64">
          <ColorSwatches value={option.color} onChange={recolor} allowNone />
        </PopoverContent>
      </Popover>
      <InlineNameInput
        serverValue={option.name}
        maxLength={100}
        ariaLabel={`Option name: ${option.name}`}
        onSave={rename}
        className="h-7 min-w-0 flex-1 rounded-[var(--radius-sm)] border border-transparent bg-transparent px-1.5 text-sm hover:border-border focus:border-accent focus:bg-surface pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:text-[length:var(--tb-text-input)]"
      />
      <button
        type="button"
        aria-label={`Move ${option.name} up`}
        disabled={index === 0}
        onClick={() => move(-1)}
        className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-ink-muted opacity-0 transition-opacity hover:bg-surface-hover hover:text-ink focus-visible:opacity-100 group-hover/opt:opacity-100 disabled:pointer-events-none disabled:opacity-0"
      >
        <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label={`Move ${option.name} down`}
        disabled={index === options.length - 1}
        onClick={() => move(1)}
        className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-ink-muted opacity-0 transition-opacity hover:bg-surface-hover hover:text-ink focus-visible:opacity-100 group-hover/opt:opacity-100 disabled:pointer-events-none disabled:opacity-0"
      >
        <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        aria-label={`Remove option ${option.name}`}
        onClick={remove}
        className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-ink-muted hover:bg-danger-soft hover:text-danger pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]"
      >
        <X
          className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
          aria-hidden="true"
        />
      </button>
    </div>
  );
}

function AddPropertyForm({
  boardId,
  count,
  inputRef,
  onCreated,
}: {
  boardId: string;
  count: number;
  inputRef?: RefObject<HTMLInputElement | null>;
  onCreated?: (property: BoardProperty) => void;
}) {
  const [name, setName] = useState("");
  useTypedText("New property", name);
  const [type, setType] = useState<PropertyType>("text");
  const [showInList, setShowInList] = useState(true);
  const create = useCreateProperty();
  const { toast } = useToast();
  const atMax = count >= BOARD_PROPERTIES_MAX;

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const text = name.trim();
    if (!text || create.isPending) return;
    try {
      const created = await create.mutateAsync({
        boardId,
        input: { name: text, type, showInList },
      });
      setName("");
      setType("text");
      setShowInList(true);
      onCreated?.(created);
    } catch (err) {
      toast({
        title: "Could not add the property",
        description: errorMessage(err, err instanceof Error ? err.message : "Failed to create the property."),
        variant: "danger",
      });
    }
  };

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="mt-3 flex items-center gap-2 border-t border-border pt-3 pointer-coarse:flex-wrap max-sm:flex-col max-sm:items-stretch"
    >
      <Input
        ref={inputRef}
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder="New property name"
        aria-label="New property name"
        maxLength={PROPERTY_NAME_MAX}
        className="min-w-0 flex-1 max-sm:flex-none"
      />
      <div className="contents max-sm:flex max-sm:items-center max-sm:gap-2">
        <div className="w-32 shrink-0 max-sm:w-auto max-sm:min-w-0 max-sm:flex-1">
          <Select
            value={type}
            onValueChange={(value) => setType(value as PropertyType)}
            options={PROPERTY_TYPE_OPTIONS}
            aria-label="New property type"
          />
        </div>
        <Checkbox checked={showInList} onCheckedChange={setShowInList} label="List" />
        <Button
          size="md"
          variant="primary"
          type="submit"
          loading={create.isPending}
          disabled={atMax || !name.trim()}
        >
          Add
        </Button>
      </div>
    </form>
  );
}
