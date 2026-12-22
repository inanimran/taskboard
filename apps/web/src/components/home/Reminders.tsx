import { useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { useState } from "react";
import { isApiError } from "../../api/client";
import { confirmReminders } from "../../api/hooks";
import type { TimeFormat } from "../../lib/date";
import { Button, useToast } from "../../ui";
import { Collapse } from "./Collapse";
import { type HomeTask, lateText, momentText } from "./homeDates";
import { usePresence } from "./presence";
import { CARD, DoneMark, SectionHeading } from "./SectionHeading";

const SHOWN = 3;
const idOf = (task: HomeTask) => task.id;

/** Reminders that went off and were not confirmed yet, however long ago. */
export function Reminders({
  reminders,
  tz,
  timeFormat,
  now,
  appear,
  onOpen,
  onTomorrow,
}: {
  /** Memoised, see `usePresence`. */
  reminders: HomeTask[];
  tz: string;
  timeFormat: TimeFormat;
  now: Date;
  appear: boolean;
  onOpen: (task: HomeTask) => void;
  onTomorrow: (task: HomeTask) => void;
}) {
  const qc = useQueryClient();
  const { toast, dismiss } = useToast();
  const [showAll, setShowAll] = useState(false);
  const present = usePresence(reminders, idOf, idOf);
  if (present.length === 0) return null;

  const shown = showAll ? present : present.slice(0, SHOWN);
  const several = present.length > 1;
  const confirm = (tasks: HomeTask[]) => {
    for (const task of tasks) dismiss(`reminder:${task.id}`);
    confirmReminders(qc, tasks.map(idOf)).catch((error: unknown) =>
      toast({
        title: "Could not confirm the reminder",
        description: isApiError(error) ? error.message : undefined,
        variant: "danger",
      }),
    );
  };

  return (
    <Collapse open={present.some((entry) => !entry.leaving)} appear={appear} className="-mx-1">
      <section aria-label="Missed reminders" className="px-1 pb-5">
        {several && (
          <SectionHeading
            title="Reminders"
            tone="quiet"
            count={reminders.length}
            action={
              <Button size="sm" variant="ghost" onClick={() => confirm(reminders)}>
                Got it for all
              </Button>
            }
          />
        )}
        <ul className={CARD}>
          {shown.map(({ item: task, leaving, done }, index) => {
            const at = task.remindAt ?? task.remindedAt;
            const late = at && lateText(at, now);
            return (
              <li key={task.id} data-task-id={task.id} inert={done}>
                <Collapse open={!leaving} appear={appear}>
                  <div
                    className={`flex min-h-9 flex-wrap items-center gap-x-2 px-2 py-1 @max-md/home:py-2 ${index > 0 ? "border-t border-border" : ""}`}
                  >
                    <span className="flex w-4 shrink-0 justify-center text-warning">
                      {done ? <DoneMark /> : <Bell className="h-3.5 w-3.5" aria-hidden="true" />}
                    </span>
                    <div className="flex min-w-0 flex-1 items-center gap-2 @max-md/home:block">
                      <p
                        title={task.title ?? undefined}
                        className="min-w-0 truncate text-sm font-medium text-ink"
                      >
                        {task.title ?? "Untitled task"}
                      </p>
                      <p className="shrink-0 text-xs text-ink-muted">
                        {at && `Reminder for ${momentText(at, now, tz, timeFormat)}`}
                        {late && `, ${late}`}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 @max-md/home:mt-1 @max-md/home:-ml-2 @max-md/home:w-full @max-md/home:pl-6">
                      <Button
                        size="sm"
                        variant="ghost"
                        className="pointer-coarse:h-8"
                        onClick={() => onTomorrow(task)}
                      >
                        Tomorrow
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="pointer-coarse:h-8"
                        onClick={() => onOpen(task)}
                      >
                        Open
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="pointer-coarse:h-8"
                        onClick={() => confirm([task])}
                      >
                        Got it
                      </Button>
                    </div>
                  </div>
                </Collapse>
              </li>
            );
          })}
        </ul>
        {present.length > shown.length && (
          <Button size="sm" variant="ghost" className="mt-1" onClick={() => setShowAll(true)}>
            Show {present.length - shown.length} more
          </Button>
        )}
      </section>
    </Collapse>
  );
}
