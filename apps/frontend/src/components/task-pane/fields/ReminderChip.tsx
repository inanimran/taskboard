import type { Task } from "@taskboard/client";
import { Bell, Check } from "lucide-react";
import { useMe, useUsers } from "../../../api/hooks";
import { reminderRecipient } from "../../../lib/assigning";
import type { TimeFormat } from "../../../lib/date";
import { formatReminderOffset, reminderAllDayHint } from "../../../lib/reminder";
import { useWorkspaceRole } from "../../../lib/workspace";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../../ui";
import { type ChipMenuProps, FIELD_INLINE_TRIGGER_CLS } from "./Chip";

const REMINDER_OPTIONS: Array<{ value: number | null; label: string }> = [
  { value: null, label: "None" },
  { value: 0, label: "At due time" },
  { value: 15, label: "15 min before" },
  { value: 60, label: "1 hour before" },
  { value: 1440, label: "1 day before" },
];

/** Only for tasks with a due date, which it counts from. */
export function ReminderChip({
  task,
  tz,
  sharedTz,
  timeFormat = "auto",
  open,
  onOpenChange,
  onSelect,
}: ChipMenuProps & {
  task: Task;
  tz?: string;
  sharedTz?: string;
  timeFormat?: TimeFormat;
  onSelect: (remindOffset: number | null) => void;
}) {
  const current = REMINDER_OPTIONS.find((r) => r.value === task.remindOffset);
  const label = current
    ? current.label
    : task.remindOffset !== null
      ? formatReminderOffset(task.remindOffset)
      : "None";

  const allDay = !task.dueHasTime;
  const allDayHint = reminderAllDayHint(timeFormat, tz, sharedTz);
  const { data: users = [] } = useUsers();
  const { data: me } = useMe();
  const role = useWorkspaceRole();
  const viewer = me?.user ? { id: me.user.id, username: me.user.username, role } : null;
  const recipient = reminderRecipient(task, users, viewer);
  const showRecipient = Boolean(recipient && recipient.id !== viewer?.id);

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Reminder: ${label}`}
          title={allDay ? allDayHint : undefined}
          className={FIELD_INLINE_TRIGGER_CLS}
        >
          <Bell className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
          {task.remindOffset === null ? (
            <span className="text-ink-muted">Reminder</span>
          ) : (
            <span className="truncate">{label}</span>
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-44">
        {REMINDER_OPTIONS.map((opt) => (
          <DropdownMenuItem
            key={String(opt.value)}
            onSelect={() => onSelect(opt.value)}
            className="justify-between"
          >
            <span>{opt.label}</span>
            {task.remindOffset === opt.value && (
              <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
            )}
          </DropdownMenuItem>
        ))}
        {showRecipient && recipient && (
          <p className="border-t border-border px-2 pt-1.5 pb-1 text-2xs text-ink-muted pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-secondary)]">
            Goes to <span className="font-medium text-ink-secondary">{recipient.username}</span>
          </p>
        )}
        {allDay && (
          <p className="px-2 pt-1 pb-1.5 text-2xs text-ink-muted pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-secondary)]">
            {allDayHint}
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
