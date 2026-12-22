import type { Task } from "@taskboard/client";
import { Check, Repeat } from "lucide-react";
import { useState } from "react";
import { formatDue, nextDue, safeTimezone, type TimeFormat } from "../../../lib/date";
import { Button, Input, Popover, PopoverContent, PopoverTrigger, Select } from "../../../ui";
import { type ChipMenuProps, FIELD_INLINE_TRIGGER_CLS } from "./Chip";

const RECURRENCE_PRESETS: Array<{ value: string; label: string }> = [
  { value: "daily", label: "Daily" },
  { value: "weekdays", label: "Weekdays" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "yearly", label: "Yearly" },
];

/** Only for tasks with a due date, which it moves. */
export function RepeatChip({
  task,
  tz,
  timeFormat,
  open,
  onOpenChange: setOpen,
  onSelect,
}: ChipMenuProps & {
  task: Task;
  tz: string;
  timeFormat?: TimeFormat;
  onSelect: (recurrence: string | null) => void;
}) {
  const [customCount, setCustomCount] = useState("2");
  const [customUnit, setCustomUnit] = useState<"days" | "weeks">("days");
  const [showCustom, setShowCustom] = useState(false);

  const preset = RECURRENCE_PRESETS.find((r) => r.value === task.recurrence);
  const display = preset
    ? preset.label
    : task.recurrence
      ? task.recurrence.charAt(0).toUpperCase() + task.recurrence.slice(1)
      : "None";

  const nextIso =
    task.recurrence && task.dueAt
      ? nextDue(
          task.recurrence,
          task.dueAt,
          task.recurrenceDay ?? 0,
          new Date(),
          safeTimezone(tz),
          task.recurrenceClock,
        )
      : null;
  const nextLabel = nextIso ? formatDue(nextIso, { tz, timeFormat }) : null;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setShowCustom(false);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Repeat: ${display}`}
          title={nextLabel ? `Next: ${nextLabel}` : undefined}
          className={FIELD_INLINE_TRIGGER_CLS}
        >
          <Repeat className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
          {task.recurrence ? (
            <span className="truncate">{display}</span>
          ) : (
            <span className="text-ink-muted">Repeat</span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-48 p-1.5">
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => {
              onSelect(null);
              setOpen(false);
            }}
            className="flex w-full items-center justify-between rounded-[var(--radius-sm)] px-2 py-1 text-left text-sm text-ink-secondary hover:bg-surface-hover cursor-pointer"
          >
            <span>None</span>
            {!task.recurrence && <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />}
          </button>
          {RECURRENCE_PRESETS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => {
                onSelect(opt.value);
                setOpen(false);
              }}
              className="flex w-full items-center justify-between rounded-[var(--radius-sm)] px-2 py-1 text-left text-sm text-ink hover:bg-surface-hover cursor-pointer"
            >
              <span>{opt.label}</span>
              {task.recurrence === opt.value && (
                <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              )}
            </button>
          ))}
          {task.recurrence && !preset && (
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="flex w-full items-center justify-between rounded-[var(--radius-sm)] px-2 py-1 text-left text-sm text-ink hover:bg-surface-hover cursor-pointer"
            >
              <span>{display}</span>
              <Check className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            </button>
          )}
          <div className="my-1 h-px bg-border" />
          {!showCustom ? (
            <button
              type="button"
              onClick={() => setShowCustom(true)}
              className="flex w-full items-center rounded-[var(--radius-sm)] px-2 py-1 text-left text-sm text-ink-secondary hover:bg-surface-hover hover:text-ink cursor-pointer"
            >
              Every N days / weeks…
            </button>
          ) : (
            <form
              className="flex items-center gap-1.5 p-1"
              onSubmit={(e) => {
                e.preventDefault();
                const n = Math.max(1, Math.min(365, Math.floor(Number(customCount) || 1)));
                onSelect(`every ${n} ${customUnit}`);
                setOpen(false);
              }}
            >
              <Input
                type="number"
                min={1}
                max={365}
                value={customCount}
                onChange={(e) => setCustomCount(e.target.value)}
                aria-label="Interval count"
                className="h-7 w-12 px-1.5 text-xs"
                autoFocus
              />
              <div className="w-20">
                <Select
                  aria-label="Interval unit"
                  value={customUnit}
                  onValueChange={(v) => setCustomUnit(v as "days" | "weeks")}
                  options={[
                    { value: "days", label: "days" },
                    { value: "weeks", label: "weeks" },
                  ]}
                  className="h-7 text-xs"
                />
              </div>
              <Button type="submit" size="sm" variant="primary" className="h-7 px-2">
                Set
              </Button>
            </form>
          )}
          {nextLabel && <p className="px-2 pt-0.5 pb-1 text-2xs text-ink-muted">Next: {nextLabel}</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
