import { useQueryClient } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { useState } from "react";
import { errorMessage } from "../../api/client";
import { confirmReminders } from "../../api/hooks";
import type { TimeFormat } from "../../lib/date";
import { Button, useToast } from "../../ui";
import { Collapse } from "./Collapse";
import { type HomeTask, lateText, momentText } from "./homeDates";
import { usePresence } from "./presence";
import { CARD, DoneMark, SectionHeading } from "./SectionHeading";

const SHOWN = 3;
/** On a narrow page the two buttons are pills that share the row's full width. */
const PILL =
  "@max-md/home:h-8 @max-md/home:flex-1 @max-md/home:rounded-full @max-md/home:border-border-strong @max-md/home:pointer-coarse:h-[var(--tb-hit-sm)]";
const idOf = (task: HomeTask) => task.id;

/** Reminders that went off and were not confirmed yet, however long ago. */
export function Reminders({
  reminders,
  tz,
  timeFormat,
  now,
  appear,
  multiUser,
  onOpen,
  onTomorrow,
}: {
  /** Memoised, see `usePresence`. */
  reminders: HomeTask[];
  tz: string;
  timeFormat: TimeFormat;
  now: Date;
  appear: boolean;
  multiUser: boolean;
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
        description: errorMessage(error),
        variant: "danger",
        group: {
          key: "failed:reminder-confirm",
          title: (count) => `Could not confirm ${count} reminders`,
        },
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
                    className={`flex min-h-9 items-center gap-x-2 px-2 py-1 @max-md/home:flex-wrap @max-md/home:items-start @max-md/home:gap-x-2.5 @max-md/home:p-3 ${index > 0 ? "border-t border-border" : ""}`}
                  >
                    <span className="flex w-4 shrink-0 justify-center text-warning @max-md/home:h-5 @max-md/home:items-center">
                      {done ? <DoneMark /> : <Bell className="h-3.5 w-3.5" aria-hidden="true" />}
                    </span>
                    <button
                      type="button"
                      onClick={() => onOpen(task)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left @max-md/home:block"
                    >
                      <span
                        title={task.title ?? undefined}
                        className="min-w-0 truncate text-sm font-medium text-ink @max-md/home:line-clamp-2 @max-md/home:whitespace-normal pointer-coarse:text-[length:var(--tb-text-body)]"
                      >
                        {task.title ?? "Untitled task"}
                      </span>{" "}
                      <span className="shrink-0 text-xs text-ink-muted @max-md/home:mt-0.5 @max-md/home:block @max-md/home:first-letter:uppercase pointer-coarse:text-[length:var(--tb-text-secondary)]">
                        {at && (
                          <>
                            <span className="@max-md/home:hidden">Reminder for </span>
                            {momentText(at, now, tz, timeFormat)}
                          </>
                        )}
                        {late && <span className="@max-md/home:hidden">, {late}</span>}
                        {multiUser && task.assigneeId === null && (
                          <span className="@max-md/home:hidden"> · Unassigned</span>
                        )}
                      </span>
                    </button>
                    <div className="flex shrink-0 items-center gap-1 @max-md/home:mt-2.5 @max-md/home:w-full @max-md/home:gap-2">
                      <Button size="sm" variant="ghost" className={PILL} onClick={() => onTomorrow(task)}>
                        Tomorrow
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="@max-md/home:hidden!"
                        onClick={() => onOpen(task)}
                      >
                        Open
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        className={`${PILL} @max-md/home:bg-surface-active`}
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
