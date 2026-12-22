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
  X,
} from "lucide-react";
import { useState } from "react";
import { useBoardLabels, useBulkTasks } from "../../api/board-hooks";
import { api, isApiError } from "../../api/client";
import { useBoards } from "../../api/hooks";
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
  useToast,
} from "../../ui";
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

export interface BulkBarProps {
  boardId: string;
  cards: BoardCards;
  selected: Task[];
  dueOpts: DueOptions;
  onClear: () => void;
}

/** Floating action bar for the rows selected in the list view. */
export function BulkBar({ boardId, cards, selected, dueOpts, onClear }: BulkBarProps) {
  const bulk = useBulkTasks();
  const { data: labels = [] } = useBoardLabels(boardId);
  const { data: boards = [] } = useBoards();
  const { toast } = useToast();
  const undoToast = useUndoToast();
  const [pickDateOpen, setPickDateOpen] = useState(false);
  const [pickedDate, setPickedDate] = useState("");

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
              undo: () => api.tasks.undoBatch(batchId).finally(() => noteMotion(ids, "move")),
            });
          } else {
            toast({ title });
          }
          if (opts.clear) onClear();
        },
        onError: (error) =>
          toast({
            title: "Could not update the tasks",
            description: isApiError(error) ? error.message : undefined,
            variant: "danger",
          }),
      },
    );
  };

  const anyOpen = selected.some((t) => t.status === "open");
  const anyDone = selected.some((t) => t.status === "done");

  return (
    <>
      <div
        role="toolbar"
        aria-label={`${selected.length} selected`}
        className="tb-toast-in fixed inset-x-3 bottom-4 z-30 mx-auto flex max-w-max flex-wrap items-center justify-center gap-1 rounded-[var(--radius-lg)] border border-border-strong bg-surface p-1.5 shadow-[var(--tb-shadow-pop)] dark:bg-surface-subtle sm:inset-x-0"
      >
        <span className="px-2 text-xs font-medium tabular-nums text-ink">{selected.length} selected</span>
        <span className="mx-0.5 hidden h-5 w-px bg-border sm:block" aria-hidden="true" />

        {anyOpen && (
          <Button size="sm" variant="ghost" onClick={() => run({ complete: true }, "Completed")}>
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">Complete</span>
          </Button>
        )}
        {anyDone && (
          <Button size="sm" variant="ghost" onClick={() => run({ reopen: true }, "Reopened")}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">Reopen</span>
          </Button>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="ghost">
              <Columns3 className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Move</span>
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

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="ghost">
              <Flag className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Priority</span>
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
            <Button size="sm" variant="ghost">
              <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Due</span>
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
            <Button size="sm" variant="ghost" disabled={labels.length === 0}>
              <Tag className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Labels</span>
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
          className="text-danger hover:text-danger"
          onClick={() => run({ delete: true }, "Deleted", { clear: true })}
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">Delete</span>
        </Button>

        <span className="mx-0.5 hidden h-5 w-px bg-border sm:block" aria-hidden="true" />
        <Button size="sm" variant="ghost" onClick={onClear} aria-label="Clear selection">
          <X className="h-3.5 w-3.5" aria-hidden="true" />
          <Kbd variant="plain" className="max-sm:hidden">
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
