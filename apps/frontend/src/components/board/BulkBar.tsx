import { useQueryClient } from "@tanstack/react-query";
import type { BoardCards, Task, TaskBulkInput } from "@taskboard/client";
import {
  ArrowRightLeft,
  CalendarDays,
  CheckCircle2,
  Columns3,
  Flag,
  RotateCcw,
  Tag,
  Trash2,
  User,
  X,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useBoardLabels, useBulkTasks } from "../../api/board-hooks";
import { errorMessage } from "../../api/client";
import { useBoards, useMultiUser } from "../../api/hooks";
import { apiOf } from "../../api/scope";
import { addDays, type DueOptions, dayKey, nextWeekDay, safeTimezone } from "../../lib/date";
import { noteMotion } from "../../lib/motion";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Kbd,
  Popover,
  PopoverContent,
  PopoverTrigger,
  useToast,
} from "../../ui";
import { AssigneePicker } from "../AssigneePicker";
import { DayPicker } from "../DayPicker";
import { StageIcon } from "../StageIcon";
import { useUndoToast } from "./undo";

type BulkPatch = Omit<TaskBulkInput, "ids" | "dryRun">;

const PRIORITY_OPTIONS: Array<{ value: Task["priority"]; label: string }> = [
  { value: "high", label: "High" },
  { value: "normal", label: "Normal" },
  { value: "low", label: "Low" },
  { value: "none", label: "No priority" },
];

/** On phones the count and the cross get a line of their own, and each action its name under its icon. */
const ACTION =
  "max-sm:h-13! max-sm:min-w-11 max-sm:flex-none max-sm:flex-col max-sm:gap-1! max-sm:px-1! max-sm:text-xs! max-sm:font-normal pointer-coarse:max-lg:h-13! pointer-coarse:max-lg:min-w-11 pointer-coarse:max-lg:flex-none pointer-coarse:max-lg:flex-col pointer-coarse:max-lg:gap-1! pointer-coarse:max-lg:px-1! pointer-coarse:max-lg:text-xs! pointer-coarse:max-lg:font-normal pointer-coarse:max-sm:[&>svg]:h-[var(--tb-icon)]! pointer-coarse:max-sm:[&>svg]:w-[var(--tb-icon)]! pointer-coarse:max-lg:[&>svg]:h-[var(--tb-icon)]! pointer-coarse:max-lg:[&>svg]:w-[var(--tb-icon)]!";

/** The action buttons scroll sideways on phones, so every one keeps a 44px touch target. */
const ACTIONS_ROW =
  "contents max-sm:order-0 max-sm:flex max-sm:w-full max-sm:items-stretch max-sm:gap-0.5 max-sm:overflow-x-auto max-sm:[scrollbar-width:none] max-sm:[&::-webkit-scrollbar]:hidden pointer-coarse:max-lg:order-0 pointer-coarse:max-lg:flex pointer-coarse:max-lg:w-full pointer-coarse:max-lg:items-stretch pointer-coarse:max-lg:gap-0.5 pointer-coarse:max-lg:overflow-x-auto pointer-coarse:max-lg:[scrollbar-width:none] pointer-coarse:max-lg:[&::-webkit-scrollbar]:hidden";

export interface BulkBarProps {
  boardId: string;
  cards: BoardCards;
  selected: Task[];
  dueOpts: DueOptions;
  onClear: () => void;
  onHeightChange?: (height: number | null) => void;
}

/** Floating action bar for the rows selected in the list view. */
export function BulkBar({ boardId, cards, selected, dueOpts, onClear, onHeightChange }: BulkBarProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const hasSelection = selected.length > 0;
  useLayoutEffect(() => {
    if (!hasSelection) {
      onHeightChange?.(null);
      return;
    }
    const el = barRef.current;
    if (!el) return;
    const report = () => onHeightChange?.(el.offsetHeight);
    report();
    const observer = new ResizeObserver(report);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasSelection, onHeightChange]);
  const bulk = useBulkTasks();
  const { data: labels = [] } = useBoardLabels(boardId);
  const { data: boards = [] } = useBoards();
  const { toast } = useToast();
  const qc = useQueryClient();
  const undoToast = useUndoToast();
  const [pickDateOpen, setPickDateOpen] = useState(false);
  const [pickedDate, setPickedDate] = useState("");
  const [assignOpen, setAssignOpen] = useState(false);
  const multiUser = useMultiUser();

  if (selected.length === 0) return null;
  const tz = safeTimezone(dueOpts.tz);
  const now = dueOpts.now ?? new Date();
  const today = dayKey(now, tz);
  const ids = selected.map((t) => t.id);
  const stages = cards.columns.flatMap((col) =>
    col.stageId ? [{ id: col.stageId, name: col.name, color: col.color }] : [],
  );
  const otherBoards = boards.filter((b) => b.id !== boardId);

  const run = (patch: BulkPatch, verb: string, opts: { clear?: boolean; suffix?: string } = {}) => {
    bulk.mutate(
      { ids, ...patch },
      {
        onSuccess: (result) => {
          const n = result.tasks;
          const extra =
            result.subtasks > 0
              ? ` and ${result.subtasks} ${result.subtasks === 1 ? "subtask" : "subtasks"}`
              : "";
          const title = `${verb} ${n} ${n === 1 ? "task" : "tasks"}${extra}${opts.suffix ?? ""}`;
          if (result.batchId) {
            const batchId = result.batchId;
            undoToast({
              title,
              undoMessage: `Undid the change to ${n} ${n === 1 ? "task" : "tasks"}`,
              undo: () =>
                apiOf(qc)
                  .tasks.undoBatch(batchId)
                  .finally(() => noteMotion(ids, "move")),
            });
          } else {
            toast({ title });
          }
          if (opts.clear) onClear();
        },
        onError: (error) =>
          toast({
            title: "Could not update the tasks",
            description: errorMessage(error),
            variant: "danger",
            group: {
              key: "failed:bulk",
              title: (count) => `Could not update ${count} selections`,
            },
          }),
      },
    );
  };

  const anyOpen = selected.some((t) => t.status === "open");
  const anyDone = selected.some((t) => t.status === "done");

  return (
    <>
      <div
        ref={barRef}
        role="toolbar"
        aria-label={`${selected.length} selected`}
        className="tb-toast-in fixed right-[max(12px,env(safe-area-inset-right))] bottom-4 left-[max(12px,env(safe-area-inset-left))] z-30 mx-auto flex max-w-max flex-wrap items-center justify-center gap-1 max-sm:max-w-none max-sm:gap-x-0 max-sm:gap-y-0.5 rounded-[var(--radius-lg)] border border-border-strong bg-surface p-1.5 shadow-[var(--tb-shadow-pop)] dark:bg-surface-subtle pointer-coarse:bottom-[max(16px,env(safe-area-inset-bottom))] pointer-coarse:max-lg:max-w-none pointer-coarse:max-lg:gap-x-0 pointer-coarse:max-lg:gap-y-0.5"
      >
        <span className="px-2 text-xs font-medium max-sm:-order-1 max-sm:flex-[1_0_calc(100%-3rem)] max-sm:text-sm! pointer-coarse:max-sm:text-[length:var(--tb-text-body)]! pointer-coarse:max-lg:-order-1 pointer-coarse:max-lg:flex-[1_0_calc(100%-3rem)] pointer-coarse:max-lg:text-[length:var(--tb-text-body)]! tabular-nums text-ink pointer-coarse:text-[length:var(--tb-text-secondary)]">
          {selected.length} selected
        </span>
        <span
          className="mx-0.5 hidden h-5 w-px bg-border sm:block pointer-coarse:max-lg:hidden!"
          aria-hidden="true"
        />
        <div className={ACTIONS_ROW}>
          {anyOpen && (
            <Button
              size="sm"
              variant="ghost"
              className={ACTION}
              onClick={() => run({ complete: true }, "Completed")}
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Complete</span>
            </Button>
          )}
          {anyDone && (
            <Button
              size="sm"
              variant="ghost"
              className={ACTION}
              onClick={() => run({ reopen: true }, "Reopened")}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reopen</span>
            </Button>
          )}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="ghost" className={ACTION}>
                <Columns3 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Move</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" side="top">
              <DropdownMenuLabel>Stage</DropdownMenuLabel>
              {stages.map((stage, index) => (
                <DropdownMenuItem key={stage.id} onSelect={() => run({ stageId: stage.id }, "Moved")}>
                  <StageIcon index={index} count={stages.length} color={stage.color} />
                  {stage.name}
                </DropdownMenuItem>
              ))}
              {otherBoards.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                      <ArrowRightLeft className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                      Move to board
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      {otherBoards.map((board) => (
                        <DropdownMenuItem
                          key={board.id}
                          onSelect={() =>
                            run({ boardId: board.id }, "Moved", { clear: true, suffix: ` to ${board.name}` })
                          }
                        >
                          <span className="truncate">{board.name}</span>
                          <span className="ml-auto text-2xs tabular-nums text-ink-muted">{board.key}</span>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {multiUser && (
            <Popover open={assignOpen} onOpenChange={setAssignOpen}>
              <PopoverTrigger asChild>
                <Button
                  size="sm"
                  variant="ghost"
                  className={ACTION}
                  aria-expanded={assignOpen}
                  aria-haspopup="dialog"
                >
                  <User className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Assign</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent side="top" align="center" className="w-60 p-2">
                <AssigneePicker
                  onPick={(user) => {
                    setAssignOpen(false);
                    run({ assigneeId: user?.id ?? null }, user ? "Assigned" : "Unassigned", {
                      suffix: user ? ` to ${user.username}` : "",
                    });
                  }}
                />
              </PopoverContent>
            </Popover>
          )}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="ghost" className={ACTION}>
                <Flag className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Priority</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" side="top">
              {PRIORITY_OPTIONS.map((option) => (
                <DropdownMenuItem
                  key={option.value}
                  onSelect={() => run({ priority: option.value }, "Updated")}
                >
                  {option.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="ghost" className={ACTION}>
                <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Due</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" side="top">
              <DropdownMenuItem onSelect={() => run({ dueAt: today }, "Updated")}>Today</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => run({ dueAt: addDays(today, 1) }, "Updated")}>
                Tomorrow
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => run({ dueAt: nextWeekDay(tz, now) }, "Updated")}>
                Next week
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  setPickedDate(today);
                  setPickDateOpen(true);
                }}
              >
                Pick a date…
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => run({ dueAt: null }, "Updated")}>
                Clear due date
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="ghost" className={ACTION} disabled={labels.length === 0}>
                <Tag className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Labels</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" side="top">
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>Add label</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {labels.map((label) => (
                    <DropdownMenuItem
                      key={label.id}
                      onSelect={() => run({ addLabelIds: [label.id] }, "Updated")}
                    >
                      <LabelSwatch color={label.color} />
                      {label.name}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>Remove label</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {labels.map((label) => (
                    <DropdownMenuItem
                      key={label.id}
                      onSelect={() => run({ removeLabelIds: [label.id] }, "Updated")}
                    >
                      <LabelSwatch color={label.color} />
                      {label.name}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            size="sm"
            variant="ghost"
            className={`${ACTION} text-danger! hover:text-danger!`}
            onClick={() => run({ delete: true }, "Deleted", { clear: true })}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Delete</span>
          </Button>
        </div>
        <span
          className="mx-0.5 hidden h-5 w-px bg-border sm:block pointer-coarse:max-lg:hidden!"
          aria-hidden="true"
        />
        <Button
          size="sm"
          variant="ghost"
          onClick={onClear}
          aria-label="Clear selection"
          className="max-sm:-order-1 max-sm:min-w-11 max-sm:px-0! pointer-coarse:max-sm:min-w-[var(--tb-control-h)] pointer-coarse:max-lg:-order-1 pointer-coarse:max-lg:min-w-[var(--tb-control-h)] pointer-coarse:max-lg:px-0! pointer-coarse:[&>svg]:h-[var(--tb-icon)]! pointer-coarse:[&>svg]:w-[var(--tb-icon)]!"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
          <Kbd variant="plain" className="max-sm:hidden pointer-coarse:hidden">
            Esc
          </Kbd>
        </Button>
      </div>

      <Dialog open={pickDateOpen} onOpenChange={setPickDateOpen}>
        <DialogContent className="max-w-xs">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!pickedDate) return;
              setPickDateOpen(false);
              run({ dueAt: pickedDate }, "Updated");
            }}
          >
            <DialogHeader>
              <DialogTitle>
                Set due date for {selected.length} {selected.length === 1 ? "task" : "tasks"}
              </DialogTitle>
            </DialogHeader>
            <DayPicker label="Due date" value={pickedDate || null} today={today} onPick={setPickedDate} />
            <DialogFooter>
              <Button variant="ghost" onClick={() => setPickDateOpen(false)}>
                Cancel
              </Button>
              <Button variant="primary" type="submit" disabled={!pickedDate}>
                Set date
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function LabelSwatch({ color }: { color: string | null }) {
  return (
    <span
      aria-hidden="true"
      className="h-2 w-2 shrink-0 rounded-full bg-ink-muted"
      style={color ? { backgroundColor: color } : undefined}
    />
  );
}
