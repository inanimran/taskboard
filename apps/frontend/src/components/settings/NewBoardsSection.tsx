import {
  type Announcements,
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  TouchSensor,
  type UniqueIdentifier,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useQueryClient } from "@tanstack/react-query";
import type { DefaultStage } from "@taskboard/client";
import { canManageMember, DEFAULT_STAGES_MAX, STAGE_NAME_MAX } from "@taskboard/core/browser";
import { GripVertical, Plus, RotateCcw, Trash2 } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { errorMessage } from "../../api/client";
import { cachedDefaultStages, saveDefaultStages } from "../../api/defaultStages";
import { useMe, useSettings } from "../../api/hooks";
import { randomId } from "../../api/ownEvents";
import { cn } from "../../lib/cn";
import { useCoarsePointer } from "../../lib/useMediaQuery";
import {
  Button,
  Input,
  Kbd,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
  Tooltip,
  useToast,
} from "../../ui";
import { ColorSwatches } from "../board/TaskMeta";
import { useUndoToast } from "../board/undo";
import { StageIcon } from "../StageIcon";
import {
  applyNames,
  builtInStages,
  followStages,
  freshList,
  isBuiltIn,
  moveRow,
  type NewName,
  nameToSave,
  recolorRow,
  removeRow,
  restoreBeforeReset,
  restoreStage,
  type StageList as StageListState,
  type StageRow,
  sameStages,
  setText,
  stagesOf,
  textsOf,
  withTexts,
} from "./defaultStages";
import {
  followStoredText,
  openStageList,
  readStageList,
  sendStageList,
  setStageList,
  subscribeStageList,
} from "./stageListStore";

export function NewBoardsSection() {
  const { data: settings, isFetching } = useSettings();
  const { data: me } = useMe();
  const stages = settings?.shared.defaultStages;
  const canEdit = canManageMember(me?.user?.role ?? null, "member");

  return (
    <section className="rounded-[var(--radius-lg)] border border-border bg-surface p-4">
      <h2 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)] pointer-coarse:leading-6">
        New boards
      </h2>
      <p className="mt-0.5 text-xs text-ink-secondary pointer-coarse:mt-1.5 pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5">
        They start with these stages. Boards you already have don’t change.
      </p>
      {settings && !canEdit && (
        <p className="mt-2 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
          Only owners and admins can change these stages.
        </p>
      )}
      {stages ? (
        <OpenStageList stages={stages} disabled={!canEdit} />
      ) : isFetching ? (
        <div className="mt-4 flex items-center gap-2 text-sm text-ink-secondary">
          <Spinner size="sm" />
          <span>Loading stages…</span>
        </div>
      ) : (
        <p className="mt-4 text-sm text-danger">Could not load the stages.</p>
      )}
    </section>
  );
}

/**
 * Opens the list before `StageList` reads it: that one stores what it shows, which would delete names not
 * read yet. Opening writes, so it can't happen while rendering. Nothing is painted in between.
 */
function OpenStageList({ stages, disabled }: { stages: DefaultStage[]; disabled: boolean }) {
  const [opened, setOpened] = useState(false);
  useLayoutEffect(() => {
    if (opened) return;
    openStageList(stages);
    setOpened(true);
  }, [opened, stages]);
  return opened && <StageList stages={stages} disabled={disabled} />;
}

function StageList({ stages: loaded, disabled }: { stages: DefaultStage[]; disabled: boolean }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const undoToast = useUndoToast();
  /** The newest list, also after this page is gone, so an undo leaves later changes alone. */
  const latest = () => cachedDefaultStages(qc) ?? loaded;
  const stages = latest();
  const stored = useSyncExternalStore(subscribeStageList, readStageList);
  const list = useMemo(() => followStages(stored, stages, randomId), [stored, stages]);
  const [announcement, setAnnouncement] = useState("");
  const [, render] = useReducer((count: number) => count + 1, 0);
  const listRef = useRef<HTMLDivElement>(null);
  /** The `data-focus` of the control that gets the focus with the next render. */
  const focusRef = useRef<string | null>(null);
  /** The `data-focus` of the control that has it. */
  const heldRef = useRef<string | null>(null);

  useLayoutEffect(() => setStageList(list), [list]);

  useLayoutEffect(() => {
    // A stage removed elsewhere while its name is typed goes on as a new one, with the focus.
    const typing = heldRef.current?.startsWith("name:") && document.activeElement === document.body;
    const target = focusRef.current ?? (typing ? heldRef.current?.replace("name:", "new:") : null);
    focusRef.current = null;
    if (!target) return;
    const element = listRef.current?.querySelector<HTMLElement>(`[data-focus="${target}"]`);
    if (element && document.activeElement !== element) element.focus();
  });

  const unsavedIds = textsOf(list)
    .map(({ id }) => id)
    .join(" ");
  useEffect(() => {
    const stops = unsavedIds
      .split(" ")
      .filter(Boolean)
      .map((id) =>
        followStoredText(id, () => heldRef.current === `name:${id}` || heldRef.current === `new:${id}`),
      );
    return () => {
      for (const stop of stops) stop();
    };
  }, [unsavedIds]);

  /** What every change starts from: saves and typing since the last render are in it. */
  const current = () => followStages(readStageList(), latest(), randomId);

  const focusOn = (target: string) => {
    focusRef.current = target;
    render();
  };

  const save = async (next: StageListState): Promise<boolean> => {
    try {
      await sendStageList(qc, next);
      return true;
    } catch (error) {
      toast({
        title: "Could not save the stages",
        description: errorMessage(error, "Failed to save the stages."),
        variant: "danger",
        group: { key: "failed:default-stages", title: () => "Could not save the stages" },
      });
      return false;
    }
  };

  /** Saves typed names, all of them or one. */
  const saveNames = (only?: string) => {
    const before = current();
    const next = applyNames(before, only);
    if (sameStages(stagesOf(before), stagesOf(next))) setStageList(next);
    else void save(next);
    return next;
  };

  const openNewName = (from: StageListState) => {
    const id = from.newNames.find((name) => !name.text.trim())?.id;
    if (id) return focusOn(`new:${id}`);
    const added = { id: randomId(), text: "", failed: false };
    setStageList({ ...from, newNames: [...from.newNames, added] });
    focusOn(`new:${added.id}`);
  };

  const dropNewName = (id: string) => setStageList(setText(current(), id, null));

  const saveNewName = (id: string, openNext: boolean) => {
    const name = current().newNames.find((other) => other.id === id);
    if (!name) return;
    if (!name.text.trim()) {
      dropNewName(id);
      if (openNext) focusOn("add");
      return;
    }
    const next = saveNames(id);
    if (!openNext) return;
    if (next.rows.length < DEFAULT_STAGES_MAX) openNewName(next);
    else focusOn("reset");
  };

  const move = (id: string, place: (from: number) => number) => {
    if (disabled) return false;
    const before = current();
    const to = place(before.rows.findIndex((row) => row.id === id));
    const next = moveRow(before, id, to);
    if (!next) return false;
    void save(next);
    setAnnouncement(`${next.rows[to]?.stage.name} moved to position ${to + 1} of ${next.rows.length}.`);
    return true;
  };

  const remove = async (id: string) => {
    const before = current();
    const index = before.rows.findIndex((row) => row.id === id);
    const stage = applyNames(before, id).rows[index]?.stage;
    const next = removeRow(before, id);
    if (!stage || !next) return;
    const neighbour = next.rows[index] ?? next.rows[index - 1];
    focusOn(next.rows.length > 1 && neighbour ? `remove:${neighbour.id}` : "add");
    if (!(await save(next))) {
      const texts = textsOf(before).filter((text) => text.id === id);
      setStageList(withTexts(readStageList(), texts));
      return;
    }
    undoToast({
      title: `Removed ${stage.name}`,
      undoMessage: `${stage.name} is back`,
      undo: () => saveDefaultStages(qc, restoreStage(latest(), stage, index)).then(() => undefined),
    });
  };

  const reset = async () => {
    const before = current();
    focusOn("add");
    if (!(await save(freshList(builtInStages(), randomId)))) {
      setStageList(withTexts(readStageList(), textsOf(before)));
      return;
    }
    // Pressing the button leaves a field without saving it, so Undo brings its text back too.
    const typed = stagesOf(applyNames(before));
    undoToast({
      title: "Reset to the default stages",
      undoMessage: "Your stages are back",
      undo: () => saveDefaultStages(qc, restoreBeforeReset(latest(), typed)).then(() => undefined),
    });
  };

  const coarse = useCoarsePointer();
  const pointer = useSensor(PointerSensor, { activationConstraint: { distance: 5 } });
  const touch = useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } });
  const sensors = useSensors(...(coarse ? [touch] : [pointer]));

  const { rows, newNames } = list;
  const indexOf = (id: UniqueIdentifier) => rows.findIndex((row) => row.id === id);
  const nameOf = (id: UniqueIdentifier) => rows[indexOf(id)]?.stage.name ?? "Stage";
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${nameOf(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over
        ? `${nameOf(active.id)} is over position ${indexOf(over.id) + 1} of ${rows.length}.`
        : `${nameOf(active.id)} is no longer over a drop target.`,
    onDragEnd: ({ active, over }) =>
      over ? `${nameOf(active.id)} dropped.` : `${nameOf(active.id)} dropped. It stays where it was.`,
    onDragCancel: ({ active }) => `Moving ${nameOf(active.id)} was cancelled. It returned to where it was.`,
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!disabled && over) move(String(active.id), () => indexOf(over.id));
  };

  const only = rows.length === 1;
  const full = rows.length >= DEFAULT_STAGES_MAX;
  const failed =
    rows.some((row) => row.failed && nameToSave(row.draft, row.stage.name)) ||
    newNames.some((name) => name.failed && name.text.trim());

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only notes which control has the focus
    <div
      ref={listRef}
      className="relative"
      onFocus={(event) => {
        heldRef.current = event.target.dataset.focus ?? null;
      }}
      onBlur={() => {
        // Switching to another window is not leaving the field.
        if (document.hasFocus()) heldRef.current = null;
      }}
    >
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={onDragEnd}
        accessibility={{ announcements }}
      >
        <SortableContext items={rows.map((row) => row.id)} strategy={verticalListSortingStrategy}>
          <ul aria-label="Stages for new boards" className="mt-4 space-y-2">
            {rows.map((row, index) => (
              <SortableStageRow
                key={row.id}
                row={row}
                index={index}
                count={rows.length}
                disabled={disabled}
                onDraft={(text) => setStageList(setText(current(), row.id, text))}
                onSaveName={() => saveNames(row.id)}
                onColor={(color) => void save(recolorRow(current(), row.id, color))}
                onMove={(offset) => {
                  if (move(row.id, (from) => from + offset)) focusOn(`move:${row.id}`);
                }}
                onRemove={() => void remove(row.id)}
              />
            ))}
            {newNames.map((name, index) => (
              <NewStageRow
                key={name.id}
                name={name}
                index={rows.length + index}
                count={rows.length + newNames.length}
                onText={(text) => setStageList(setText(current(), name.id, text))}
                onSave={(openNext) => saveNewName(name.id, openNext)}
                onDrop={() => {
                  dropNewName(name.id);
                  focusOn("add");
                }}
              />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {only && (
        <p className="mt-2 text-xs text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5">
          A board needs at least one stage.
        </p>
      )}
      {failed && (
        <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-danger pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5">
          Could not save. Your change is still here.
          <Button size="sm" onClick={() => saveNames()}>
            Try again
          </Button>
        </p>
      )}
      <div className="mt-2 flex flex-wrap justify-between gap-2">
        <Button
          variant="ghost"
          data-focus="add"
          disabled={disabled || full}
          onMouseDown={keepFocus}
          onClick={() => openNewName(current())}
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Add stage</span>
        </Button>
        <Button
          variant="ghost"
          data-focus="reset"
          disabled={disabled || isBuiltIn(stages)}
          onMouseDown={keepFocus}
          onClick={() => void reset()}
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Reset to default</span>
        </Button>
      </div>
    </div>
  );
}

/** Leaving an empty new field removes it, and the pressed button would move away before the click. */
const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();

const ICON_BUTTON =
  "flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:pointer-events-none disabled:opacity-50 pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]";
const ICON = "h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]";
const ROW = "flex items-center gap-2 pointer-coarse:gap-1";

function SortableStageRow({
  row: { id, stage, draft },
  index,
  count,
  disabled,
  onDraft,
  onSaveName,
  onColor,
  onMove,
  onRemove,
}: {
  row: StageRow;
  index: number;
  count: number;
  disabled: boolean;
  onDraft: (text: string | null) => void;
  onSaveName: () => void;
  onColor: (color: string | null) => void;
  onMove: (offset: number) => void;
  onRemove: () => void;
}) {
  const [picking, setPicking] = useState(false);
  const only = count === 1;
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: disabled || only,
  });

  const onHandleKey = (event: KeyboardEvent) => {
    if (!event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    onMove(event.key === "ArrowUp" ? -1 : 1);
  };

  const onNameKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onDraft(null);
      event.currentTarget.blur();
    }
  };

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(ROW, isDragging && "opacity-40")}
    >
      <Tooltip content={<MoveHint />} shortcut="shift+arrowdown">
        <button
          ref={setActivatorNodeRef}
          type="button"
          data-focus={`move:${id}`}
          aria-label={`Move ${stage.name}`}
          aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown"
          disabled={disabled || only}
          {...listeners}
          onKeyDown={onHandleKey}
          className={cn(
            ICON_BUTTON,
            "cursor-grab touch-manipulation select-none [-webkit-touch-callout:none] active:cursor-grabbing",
          )}
        >
          <GripVertical className={ICON} aria-hidden="true" />
        </button>
      </Tooltip>
      <Popover open={picking} onOpenChange={setPicking}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Color of ${stage.name}`}
            disabled={disabled}
            className={cn(ICON_BUTTON, "cursor-pointer", picking && "bg-surface-hover")}
          >
            <StageIcon index={index} count={count} color={stage.color} />
          </button>
        </PopoverTrigger>
        <PopoverContent className="p-2 pointer-coarse:w-64">
          <ColorSwatches
            value={stage.color}
            allowNone
            onChange={(color) => {
              setPicking(false);
              if (color !== stage.color) onColor(color);
            }}
          />
        </PopoverContent>
      </Popover>
      <Input
        data-focus={`name:${id}`}
        value={draft ?? stage.name}
        maxLength={STAGE_NAME_MAX}
        aria-label={`Stage name: ${stage.name}`}
        disabled={disabled}
        onChange={(event) => onDraft(event.target.value)}
        onBlur={onSaveName}
        onKeyDown={onNameKey}
        className="min-w-0 flex-1"
      />
      <RemoveButton
        label={`Remove ${stage.name}`}
        focusKey={`remove:${id}`}
        disabled={disabled || only}
        onClick={onRemove}
      />
    </li>
  );
}

function MoveHint(): ReactNode {
  return (
    <span className="inline-flex items-center gap-1.5">
      Move <Kbd variant="inverse">shift+arrowup</Kbd>
    </span>
  );
}

/** The field under the list. Its circle shows the place the stage will get; its color comes later. */
function NewStageRow({
  name,
  index,
  count,
  onText,
  onSave,
  onDrop,
}: {
  name: NewName;
  index: number;
  count: number;
  onText: (text: string) => void;
  /** `openNext` after Enter, to type several in a row. */
  onSave: (openNext: boolean) => void;
  onDrop: () => void;
}) {
  return (
    <li className={ROW}>
      <button type="button" aria-label="Move the new stage" disabled className={ICON_BUTTON}>
        <GripVertical className={ICON} aria-hidden="true" />
      </button>
      <span className="flex h-6 w-6 shrink-0 items-center justify-center pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]">
        <StageIcon index={index} count={count} />
      </span>
      <Input
        data-focus={`new:${name.id}`}
        value={name.text}
        maxLength={STAGE_NAME_MAX}
        placeholder="Stage name"
        aria-label="New stage name"
        onChange={(event) => onText(event.target.value)}
        onBlur={() => {
          // Switching to another window is not leaving the field.
          if (document.hasFocus()) onSave(false);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") {
            event.preventDefault();
            onSave(true);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onDrop();
          }
        }}
        className="min-w-0 flex-1"
      />
      <RemoveButton label="Remove the new stage" holdFocus onClick={onDrop} />
    </li>
  );
}

function RemoveButton({
  label,
  focusKey,
  disabled = false,
  holdFocus = false,
  onClick,
}: {
  label: string;
  focusKey?: string;
  disabled?: boolean;
  /** Leaves the focus in the field on press, which would otherwise save its text first. */
  holdFocus?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-focus={focusKey}
      aria-label={label}
      disabled={disabled}
      onMouseDown={holdFocus ? keepFocus : undefined}
      onClick={onClick}
      className={cn(ICON_BUTTON, "cursor-pointer")}
    >
      <Trash2 className={ICON} aria-hidden="true" />
    </button>
  );
}
