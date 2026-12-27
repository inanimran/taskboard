import type { Task } from "@taskboard/client";
import { Calendar } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "../../../lib/cn";
import {
  composeDueAt,
  dayKey,
  dueState,
  formatDue,
  formatInputClock,
  safeTimezone,
  splitDue,
  type TimeFormat,
  zonedParts,
} from "../../../lib/date";
import { parseTimeText } from "../../../lib/quickAdd";
import type { DateEdit } from "../../../lib/useTaskActions";
import { Button, Input, Popover, PopoverContent, PopoverTrigger } from "../../../ui";
import { DayPicker } from "../../DayPicker";
import { type ChipMenuProps, FIELD_INLINE_TRIGGER_CLS } from "./Chip";

const DUE_TONES: Record<string, string | undefined> = { overdue: "text-danger", today: "text-accent" };

const stepClock = (time: string, deltaMinutes: number): string => {
  const hh = Number(time.slice(0, 2));
  const mm = Number(time.slice(3, 5));
  const total = (((hh * 60 + mm + deltaMinutes) % 1440) + 1440) % 1440;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
};

const timePlaceholder = (timeFormat: TimeFormat): string => {
  if (timeFormat === "24h") return "e.g. 17:30 or 1730";
  if (timeFormat === "12h") return "e.g. 5:30 PM";
  return "e.g. 5:30 PM or 17:30";
};

export function DueChip({
  task,
  tz,
  timeFormat = "auto",
  open,
  onOpenChange: setOpen,
  onSave,
}: ChipMenuProps & {
  task: Task;
  tz: string;
  timeFormat?: TimeFormat;
  /** `edit` is the same for all changes made while the picker stays open. */
  onSave: (dueAt: string | null, edit: DateEdit) => void;
}) {
  const parsed = splitDue(task.dueAt, tz);
  const initialTime = parsed?.time ?? "";
  const [dateInput, setDateInput] = useState(parsed?.date ?? "");
  const [timeInput, setTimeInput] = useState(() =>
    initialTime ? formatInputClock(initialTime, timeFormat) : "",
  );
  const [timeClock, setTimeClock] = useState(initialTime);
  const [timeEdited, setTimeEdited] = useState(false);
  const lastCommittedRef = useRef<string | null>(null);

  const editRef = useRef<DateEdit | null>(null);
  if (!open) editRef.current = null;
  const save = (dueAt: string | null) => {
    const { remindOffset, recurrence } = task;
    editRef.current ??= {
      key: `due:${task.id}:${Date.now()}`,
      before: { dueAt: task.dueAt, remindOffset, recurrence },
    };
    onSave(dueAt, editRef.current);
  };

  useEffect(() => {
    const next = splitDue(task.dueAt, tz);
    const clock = next?.time ?? "";
    setDateInput(next?.date ?? "");
    setTimeInput(clock ? formatInputClock(clock, timeFormat) : "");
    setTimeClock(clock);
    setTimeEdited(false);
    lastCommittedRef.current = null;
  }, [task.dueAt, tz, timeFormat]);

  const trimmedDate = dateInput.trim();
  const trimmedTime = timeInput.trim();
  const isTimeInvalid =
    timeEdited && trimmedTime !== "" && parseTimeText(trimmedTime, { allowDot: true }) === null;
  const hasInvalid = isTimeInvalid;

  const originalSubMinuteMs = (() => {
    if (!parsed?.time || !task.dueAt) return 0;
    const at = new Date(task.dueAt);
    if (Number.isNaN(at.getTime())) return 0;
    const parts = zonedParts(at, safeTimezone(tz));
    return parts.ss * 1000 + at.getUTCMilliseconds();
  })();

  const summary = formatDue(task.dueAt, { tz, timeFormat });
  const state = task.status === "open" ? dueState(task.dueAt, { tz }) : "none";
  const today = dayKey(new Date(), safeTimezone(tz));

  const composeForSave = (date: string, clock: string, keepSeconds: boolean): string | null => {
    const base = composeDueAt(date, clock, tz);
    if (!base) return null;
    if (!keepSeconds || !originalSubMinuteMs) return base;
    return new Date(new Date(base).getTime() + originalSubMinuteMs).toISOString();
  };

  const commitIfValid = (d: string, canonicalTime: string, keepSeconds: boolean): boolean => {
    const cleanDate = d.trim();
    if (!cleanDate) return false;
    const next = composeForSave(cleanDate, canonicalTime, keepSeconds);
    if (!next) return false;
    if (next !== task.dueAt && next !== lastCommittedRef.current) {
      lastCommittedRef.current = next;
      save(next);
    }
    return true;
  };

  const editedClock = (): string | null => {
    if (trimmedTime === "") return "";
    return parseTimeText(trimmedTime, { allowDot: true });
  };

  const currentClock = (): string | null => (timeEdited ? editedClock() : timeClock);

  const resetToServer = () => {
    const next = splitDue(task.dueAt, tz);
    const clock = next?.time ?? "";
    setDateInput(next?.date ?? "");
    setTimeInput(clock ? formatInputClock(clock, timeFormat) : "");
    setTimeClock(clock);
    setTimeEdited(false);
  };

  const stepTime = (deltaMinutes: number) => {
    const base = (timeEdited ? editedClock() : null) || timeClock || "00:00";
    const nextCanonical = stepClock(base, deltaMinutes);
    setTimeInput(formatInputClock(nextCanonical, timeFormat));
    setTimeClock(nextCanonical);
    setTimeEdited(true);
    if (trimmedDate) {
      commitIfValid(trimmedDate, nextCanonical, false);
    }
  };

  const clearExplicitly = () => {
    setDateInput("");
    setTimeInput("");
    setTimeClock("");
    setTimeEdited(false);
    if (task.dueAt !== null) {
      save(null);
    }
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          if (hasInvalid || !trimmedDate) {
            resetToServer();
          } else if (timeEdited) {
            const clock = editedClock();
            if (clock !== null) commitIfValid(trimmedDate, clock, false);
          }
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={summary ? `Due: ${summary}${state === "overdue" ? ", overdue" : ""}` : "Set due date"}
          className={FIELD_INLINE_TRIGGER_CLS}
        >
          <Calendar
            className={cn("h-3.5 w-3.5 shrink-0", DUE_TONES[state] ?? "text-ink-muted")}
            aria-hidden="true"
          />
          <span className={cn("truncate tabular-nums", summary ? DUE_TONES[state] : "text-ink-muted")}>
            {summary ?? "Set date"}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="space-y-3 p-3">
        <DayPicker
          label="Due date"
          value={trimmedDate && !hasInvalid ? trimmedDate : null}
          today={today}
          onPick={(day) => {
            setDateInput(day);
            const clock = currentClock();
            if (clock !== null) commitIfValid(day, clock, !timeEdited);
          }}
        />

        <div>
          <label
            htmlFor={`due-time-${task.id}`}
            className="mb-1 block text-2xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]"
          >
            Time <span className="opacity-75">(optional)</span>
          </label>
          <Input
            id={`due-time-${task.id}`}
            type="text"
            inputMode="text"
            autoComplete="off"
            spellCheck={false}
            placeholder={timePlaceholder(timeFormat)}
            aria-describedby={hasInvalid ? `due-time-error-${task.id}` : undefined}
            invalid={isTimeInvalid}
            value={timeInput}
            onChange={(e) => {
              const nextTime = e.target.value;
              setTimeInput(nextTime);
              setTimeEdited(true);
              if (!trimmedDate) return;
              const trimmed = nextTime.trim();
              if (trimmed === "") {
                setTimeClock("");
                commitIfValid(trimmedDate, "", false);
                return;
              }
              const clock = parseTimeText(trimmed, { allowDot: true });
              if (clock !== null) {
                setTimeClock(clock);
                commitIfValid(trimmedDate, clock, false);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                e.preventDefault();
                stepTime(e.key === "ArrowUp" ? 15 : -15);
              }
            }}
            className="h-7 px-2 text-xs tabular-nums pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-input)]"
          />
          {hasInvalid && (
            <p id={`due-time-error-${task.id}`} role="alert" className="mt-1 text-2xs text-danger">
              Enter a valid time like 3:30 PM, 15:30 or 1530.
            </p>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border pt-2 text-2xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
          <span className="truncate" title={`Time zone: ${tz}`}>
            {tz}
          </span>
          <div className="flex items-center gap-1.5">
            {(task.dueAt || trimmedDate) && (
              <Button size="sm" variant="ghost" onClick={clearExplicitly}>
                Clear
              </Button>
            )}
            <Button
              size="sm"
              variant="primary"
              disabled={hasInvalid}
              onClick={() => {
                if (hasInvalid) return;
                if (trimmedDate) {
                  if (timeEdited) {
                    const clock = editedClock();
                    if (clock !== null) commitIfValid(trimmedDate, clock, false);
                  }
                } else {
                  resetToServer();
                }
                setOpen(false);
              }}
            >
              Done
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
