import { useQueryClient } from "@tanstack/react-query";
import type { BoardStage, Task, TaskDependencyRef } from "@taskboard/client";
import { Plus, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { errorMessage, isApiError } from "../../../api/client";
import { useStages, useTasks, useUpdateDependencies } from "../../../api/hooks";
import { findTaskInCaches } from "../../../api/hooks/taskCaches";
import { cn } from "../../../lib/cn";
import { useOpenTask } from "../../../lib/useOpenTask";
import { useTaskActions } from "../../../lib/useTaskActions";
import {
  Input,
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverList,
  PopoverTrigger,
  useToast,
} from "../../../ui";
import { StageIcon } from "../../StageIcon";
import {
  dependencyRef,
  filterDependencyCandidates,
  MAX_DEPENDENCIES,
  pickableDependencies,
} from "../dependencies";
import { useTaskGone } from "../taskGone";
import { type ChipMenuProps, FIELD_GHOST_CLS, FIELD_LABEL_CLS, PropertyRow } from "./Chip";

function StageForDependency({
  dep,
  stages,
}: {
  dep: Pick<TaskDependencyRef, "stageId" | "status">;
  stages: readonly BoardStage[];
}) {
  const index = dep.stageId ? stages.findIndex((stage) => stage.id === dep.stageId) : -1;
  const stage = index >= 0 ? stages[index] : undefined;
  return (
    <StageIcon
      index={Math.max(index, 0)}
      count={stages.length}
      color={stage?.color}
      empty={!stage}
      done={dep.status === "done"}
    />
  );
}

function DependencyItem({
  dep,
  stages,
  onOpen,
  onRemove,
}: {
  dep: TaskDependencyRef;
  stages: readonly BoardStage[];
  onOpen: () => void;
  onRemove?: () => void;
}) {
  const done = dep.status === "done";
  const gone = useTaskGone();
  return (
    <span className="group/dep relative -ml-[7px] -mr-1.5 flex h-6 w-[calc(100%+13px)] min-w-0 items-center pointer-coarse:h-[var(--tb-row-h)]">
      <button
        type="button"
        onClick={onOpen}
        title={dep.title?.trim() || dep.identifier}
        aria-label={`Open ${dep.identifier}${dep.title ? ` ${dep.title}` : ""}`}
        className={cn(
          "flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-[var(--radius-md)] pl-1.5 text-left text-xs text-ink transition-colors duration-100 hover:bg-surface-hover pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-2 pointer-coarse:text-[length:var(--tb-text-body)]",
          onRemove ? "pr-1.5 group-hover/dep:pr-7 pointer-coarse:pr-10" : "pr-1.5",
        )}
      >
        <StageForDependency dep={dep} stages={stages} />
        <span className="min-w-16 shrink-0 whitespace-nowrap text-ink-muted tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]">
          {dep.identifier}
        </span>
        <span className={cn("min-w-0 flex-1 truncate", done && "text-ink-muted")}>
          {dep.title?.trim() || "Untitled task"}
        </span>
      </button>
      {onRemove && (
        // Over the end of the row, so nothing in the title shifts on hover.
        <button
          type="button"
          onClick={onRemove}
          disabled={gone}
          aria-label={`Remove dependency ${dep.identifier}`}
          className="absolute inset-y-0 right-0 flex w-6 cursor-pointer items-center justify-center rounded-r-[var(--radius-md)] bg-surface-hover text-ink-muted opacity-0 transition-opacity duration-100 hover:text-ink focus-visible:opacity-100 disabled:hidden group-hover/dep:opacity-100 pointer-coarse:w-[var(--tb-hit-sm)] pointer-coarse:bg-transparent pointer-coarse:opacity-100"
        >
          <X className="h-3 w-3 pointer-coarse:h-4 pointer-coarse:w-4" aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

/** "Depends on" / "Required by" share the same two-column grid as the rest of the properties. */
function DependencyLine({
  label,
  labelSlot,
  children,
}: {
  label: string;
  labelSlot?: ReactNode;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: not a form
    <div role="group" aria-label={label}>
      <PropertyRow label={label} labelSlot={labelSlot}>
        <div className="flex min-w-0 flex-col">{children}</div>
      </PropertyRow>
    </div>
  );
}

export function DependsOnLine({ task, open, onOpenChange: setOpen }: ChipMenuProps & { task: Task }) {
  const stages = useStages(task.boardId).data ?? [];
  const qc = useQueryClient();
  const updateDependencies = useUpdateDependencies();
  const { addDependency } = useTaskActions();
  const gone = useTaskGone();
  const { openTask } = useOpenTask();
  const { toast } = useToast();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const listId = useId();

  const { data: boardTaskList } = useTasks(
    { boardId: task.boardId, status: "all", limit: 500 },
    { enabled: open },
  );
  const boardTasks = boardTaskList?.tasks ?? [];

  const dependsOn = task.dependsOn;
  const atLimit = dependsOn.length >= MAX_DEPENDENCIES;
  const candidates = useMemo(() => pickableDependencies(task, boardTasks), [task, boardTasks]);
  const trimmedQuery = query.trim();
  const filtered = useMemo(
    () => filterDependencyCandidates(candidates, trimmedQuery),
    [candidates, trimmedQuery],
  );
  const active = Math.min(activeIndex, Math.max(0, filtered.length - 1));

  useEffect(() => {
    setActiveIndex((index) => Math.min(index, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);

  const latestDependsOn = () => {
    const latest = findTaskInCaches(qc, task.id) ?? task;
    return latest.dependsOn;
  };

  /** Undoes a removal, so it offers no Undo of its own. */
  const restoreDependency = async (dep: TaskDependencyRef) => {
    const current = latestDependsOn();
    if (current.some((item) => item.id === dep.id)) return false;
    try {
      await updateDependencies.mutateAsync({
        idOrKey: task.id,
        patch: { addDependsOn: [dep.id] },
        optimisticDependsOn: [...current, dep],
      });
      return true;
    } catch (err) {
      if (!findTaskInCaches(qc, task.id)) return false;
      if (isApiError(err) && err.status === 404) return false;
      if (isApiError(err) && (err.status === 0 || err.status >= 500)) return "failed";
      toast({
        title: "Could not add dependency",
        description: errorMessage(err, "Failed to add the dependency."),
        variant: "danger",
        group: {
          key: "failed:dependency",
          title: (count) => `Could not update ${count} dependencies`,
        },
      });
      return false;
    }
  };

  const removeDependency = async (dep: TaskDependencyRef) => {
    const current = latestDependsOn();
    if (!current.some((item) => item.id === dep.id)) return;
    const optimisticDependsOn = current.filter((item) => item.id !== dep.id);
    try {
      await updateDependencies.mutateAsync({
        idOrKey: task.id,
        patch: { removeDependsOn: [dep.id] },
        optimisticDependsOn,
      });
      toast({
        title: `Removed ${dep.identifier}`,
        undoMessage: `${dep.identifier} is back`,
        duration: 8000,
        action: {
          label: "Undo",
          onClick: () => restoreDependency(dep),
        },
      });
    } catch (err) {
      toast({
        title: "Could not remove dependency",
        description: errorMessage(err, "Failed to remove the dependency."),
        variant: "danger",
        group: {
          key: "failed:dependency",
          title: (count) => `Could not update ${count} dependencies`,
        },
      });
    }
  };

  const pick = (candidate: Task) => {
    addDependency(task, dependencyRef(candidate));
  };

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex(Math.min(filtered.length - 1, active + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex(Math.max(0, active - 1));
    } else if (event.key === "Enter") {
      const choice = filtered[active];
      if (choice) {
        event.preventDefault();
        pick(choice);
      }
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <DependencyLine
        label="Depends on"
        labelSlot={
          dependsOn.length > 0 ? (
            <div className={`${FIELD_LABEL_CLS} gap-1 pointer-coarse:gap-0`}>
              <span className="truncate">Depends on</span>
              <PopoverTrigger asChild>
                <button
                  ref={addButtonRef}
                  type="button"
                  aria-label="Add dependency"
                  disabled={gone || (atLimit && !open)}
                  title={atLimit ? `At most ${MAX_DEPENDENCIES} dependencies` : "Add dependency"}
                  className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-md)] text-ink-muted transition-colors duration-100 hover:bg-surface-hover hover:text-ink data-[state=open]:bg-surface-hover data-[state=open]:text-ink disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:-mx-3 pointer-coarse:h-[var(--tb-hit-sm)] pointer-coarse:w-[var(--tb-hit-sm)]"
                >
                  <Plus
                    className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
                    aria-hidden="true"
                  />
                </button>
              </PopoverTrigger>
            </div>
          ) : undefined
        }
      >
        <PopoverAnchor asChild>
          <div className="flex min-w-0 flex-col">
            {dependsOn.map((dep) => (
              <DependencyItem
                key={dep.id}
                dep={dep}
                stages={stages}
                onOpen={() => openTask(dep.identifier)}
                onRemove={() => void removeDependency(dep)}
              />
            ))}
            {dependsOn.length === 0 && (
              <div>
                <PopoverTrigger asChild>
                  <button
                    ref={addButtonRef}
                    type="button"
                    aria-label="Add dependency"
                    disabled={gone || (atLimit && !open)}
                    title={atLimit ? `At most ${MAX_DEPENDENCIES} dependencies` : "Add dependency"}
                    className={cn(FIELD_GHOST_CLS, "disabled:cursor-not-allowed disabled:opacity-50")}
                  >
                    <Plus className="-ml-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Add dependency</span>
                  </button>
                </PopoverTrigger>
              </div>
            )}
          </div>
        </PopoverAnchor>
      </DependencyLine>

      <PopoverContent
        align="start"
        className="w-64 space-y-2 p-2"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (document.activeElement === document.body) {
            addButtonRef.current?.focus({ preventScroll: true });
          }
        }}
      >
        <Input
          ref={inputRef}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={onInputKeyDown}
          placeholder="Filter tasks…"
          aria-label="Filter tasks to depend on"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={filtered[active] ? `${listId}-${active}` : undefined}
          autoFocus
          maxLength={100}
          className="h-7 text-sm"
        />
        <PopoverList id={listId} role="listbox" aria-label="Tasks to depend on">
          {atLimit && (
            <p className="px-2 py-2 text-xs text-ink-muted">
              At most {MAX_DEPENDENCIES} dependencies per task.
            </p>
          )}
          {!atLimit && filtered.length === 0 && (
            <p className="px-2 py-2 text-xs text-ink-muted">
              {trimmedQuery ? "No matching open tasks." : "No open tasks to add."}
            </p>
          )}
          {!atLimit &&
            filtered.map((candidate, index) => (
              <button
                key={candidate.id}
                id={`${listId}-${index}`}
                type="button"
                role="option"
                aria-selected={index === active}
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => pick(candidate)}
                className={cn(
                  "flex h-7 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-sm text-ink pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-2.5 pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]",
                  index === active ? "bg-surface-hover" : "hover:bg-surface-hover",
                )}
              >
                <StageForDependency
                  dep={{ stageId: candidate.stageId, status: candidate.status }}
                  stages={stages}
                />
                <span className="min-w-16 shrink-0 whitespace-nowrap text-2xs tabular-nums text-ink-muted">
                  {candidate.identifier}
                </span>
                <span className="min-w-0 flex-1 truncate">{candidate.title?.trim() || "Untitled task"}</span>
              </button>
            ))}
        </PopoverList>
      </PopoverContent>
    </Popover>
  );
}

export function RequiredByLine({ task }: { task: Task }) {
  const stages = useStages(task.boardId).data ?? [];
  const { openTask } = useOpenTask();
  return (
    <DependencyLine label="Required by">
      {task.requiredBy.map((dep) => (
        <DependencyItem key={dep.id} dep={dep} stages={stages} onOpen={() => openTask(dep.identifier)} />
      ))}
    </DependencyLine>
  );
}
