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
  sharedTz,
  timeFormat,
  open,
  onOpenChange: setOpen,
  onSelect,
}: ChipMenuProps & {
  task: Task;
  /** The caller's zone for showing the next date. */
  tz: string;
  /** The shared zone the repeat rule runs in. */
  sharedTz?: string;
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
          safeTimezone(sharedTz ?? tz),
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
      <PopoverContent align="start" className="w-48 p-1.5 pointer-coarse:w-64">
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => {
              onSelect(null);
              setOpen(false);
            }}
            className="flex w-full items-center justify-between rounded-[var(--radius-sm)] px-2 py-1 text-left text-sm text-ink-secondary hover:bg-surface-hover cursor-pointer pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]"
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
              className="flex w-full items-center justify-between rounded-[var(--radius-sm)] px-2 py-1 text-left text-sm text-ink hover:bg-surface-hover cursor-pointer pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]"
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
              className="flex w-full items-center justify-between rounded-[var(--radius-sm)] px-2 py-1 text-left text-sm text-ink hover:bg-surface-hover cursor-pointer pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]"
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
              className="flex w-full items-center rounded-[var(--radius-sm)] px-2 py-1 text-left text-sm text-ink-secondary hover:bg-surface-hover hover:text-ink cursor-pointer pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]"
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
                className="h-7 w-12 px-1.5 text-xs pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:w-16 pointer-coarse:text-[length:var(--tb-text-input)]"
                autoFocus
              />
              <div className="w-20 pointer-coarse:w-24">
                <Select
                  aria-label="Interval unit"
                  value={customUnit}
                  onValueChange={(v) => setCustomUnit(v as "days" | "weeks")}
                  options={[
                    { value: "days", label: "days" },
                    { value: "weeks", label: "weeks" },
                  ]}
                  className="h-7 text-xs pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:text-[length:var(--tb-text-body)]"
                />
              </div>
              <Button
                type="submit"
                size="sm"
                variant="primary"
                className="h-7 px-2 pointer-coarse:h-[var(--tb-control-h)]"
              >
                Set
              </Button>
            </form>
          )}
          {nextLabel && (
            <p className="px-2 pt-0.5 pb-1 text-2xs text-ink-muted pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-secondary)]">
              Next: {nextLabel}
            </p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
