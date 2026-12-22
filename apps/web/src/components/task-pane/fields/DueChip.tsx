import type { Task } from "@taskboard/client";
import { Calendar } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "../../../lib/cn";
import {
  composeDueAt,
  dayKey,
  dueState,
  formatClock,
  formatDue,
  safeTimezone,
  splitDue,
  type TimeFormat,
} from "../../../lib/date";
import { parseTimeText } from "../../../lib/quickAdd";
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
  onSave: (dueAt: string | null) => void;
}) {
  const parsed = splitDue(task.dueAt, tz);
  const showTime = (clock: string | undefined) => (clock ? formatClock(clock, timeFormat) : "");
  const [dateInput, setDateInput] = useState(parsed?.date ?? "");
  const [timeInput, setTimeInput] = useState(showTime(parsed?.time));

  useEffect(() => {
    const next = splitDue(task.dueAt, tz);
    setDateInput(next?.date ?? "");
    setTimeInput(next?.time ? formatClock(next.time, timeFormat) : "");
  }, [task.dueAt, tz, timeFormat]);

  const trimmedDate = dateInput.trim();
  const trimmedTime = timeInput.trim();
  const parsedTime = trimmedTime === "" ? "" : parseTimeText(trimmedTime);
  const isTimeInvalid = parsedTime === null;
  const hasInvalid = isTimeInvalid;

  const summary = formatDue(task.dueAt, { tz, timeFormat });
  const state = task.status === "open" ? dueState(task.dueAt, { tz }) : "none";
  const today = dayKey(new Date(), safeTimezone(tz));

  const commitIfValid = (d: string, canonicalTime: string): boolean => {
    const cleanDate = d.trim();
    if (!cleanDate) return false;
    const next = composeDueAt(cleanDate, canonicalTime, tz);
    if (!next) return false;
    if (next !== task.dueAt) {
      onSave(next);
    }
    return true;
  };

  const commitFromText = (d: string, text: string): boolean => {
    const trimmed = text.trim();
    if (trimmed === "") return commitIfValid(d, "");
    const time = parseTimeText(trimmed);
    return time === null ? false : commitIfValid(d, time);
  };

  const resetToServer = () => {
    const next = splitDue(task.dueAt, tz);
    setDateInput(next?.date ?? "");
    setTimeInput(next?.time ? formatClock(next.time, timeFormat) : "");
  };

  const stepTime = (deltaMinutes: number) => {
    const base = parsedTime || parsed?.time || "00:00";
    const nextCanonical = stepClock(base, deltaMinutes);
    setTimeInput(formatClock(nextCanonical, timeFormat));
    if (trimmedDate) {
      commitIfValid(trimmedDate, nextCanonical);
    }
  };

  const clearExplicitly = () => {
    setDateInput("");
    setTimeInput("");
    if (task.dueAt !== null) {
      onSave(null);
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
          } else {
            commitFromText(trimmedDate, trimmedTime);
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
            commitFromText(day, timeInput);
          }}
        />

        <div>
          <label htmlFor={`due-time-${task.id}`} className="mb-1 block text-2xs text-ink-muted">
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
              if (trimmedDate && parseTimeText(nextTime.trim()) !== null) {
                commitFromText(trimmedDate, nextTime);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                e.preventDefault();
                stepTime(e.key === "ArrowUp" ? 15 : -15);
              }
            }}
            className="h-7 px-2 text-xs tabular-nums"
          />
          {hasInvalid && (
            <p id={`due-time-error-${task.id}`} role="alert" className="mt-1 text-2xs text-danger">
              Enter a valid time like 3:30 PM, 15:30 or 1530.
            </p>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border pt-2 text-2xs text-ink-muted">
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
                  commitFromText(trimmedDate, trimmedTime);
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
