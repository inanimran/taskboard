import { useQueryClient } from "@tanstack/react-query";
import { Bot } from "lucide-react";
import { errorMessage } from "../../api/client";
import { markAssignmentsSeen, useUsers } from "../../api/hooks";
import { formatRelativeTime } from "../../lib/date";
import { Button, useToast } from "../../ui";
import { Avatar } from "../Avatar";
import { describeActor } from "../board/TaskMeta";
import { Collapse } from "./Collapse";
import type { HomeTask } from "./homeDates";
import { usePresence } from "./presence";
import { CARD, DoneMark, SectionHeading } from "./SectionHeading";

const idOf = (task: HomeTask) => task.id;
const PILL = "@max-md/home:flex-1 @max-md/home:rounded-full @max-md/home:border-border-strong";

/** Tasks assigned to me that I have not opened or cleared yet. Gone when empty. */
export function AssignedToYou({
  assigned,
  now,
  appear,
  onOpen,
}: {
  /** Memoised, see `usePresence`. */
  assigned: HomeTask[];
  now: Date;
  appear: boolean;
  onOpen: (task: HomeTask) => void;
}) {
  const qc = useQueryClient();
  const { data: users = [] } = useUsers();
  const { toast } = useToast();
  const present = usePresence(assigned, idOf, idOf);
  if (present.length === 0) return null;

  const failed = (error: unknown) =>
    toast({
      title: "Could not mark the assignment as seen",
      description: errorMessage(error),
      variant: "danger",
      group: {
        key: "failed:assignment-seen",
        title: (count) => `Could not mark ${count} assignments as seen`,
      },
    });
  const clear = (tasks: HomeTask[]) => {
    void markAssignmentsSeen(
      qc,
      tasks.map((task) => task.id),
    ).catch(failed);
  };
  const open = (task: HomeTask) => {
    clear([task]);
    onOpen(task);
  };

  return (
    <Collapse open={present.some((entry) => !entry.leaving)} appear={appear}>
      <section aria-label="Assigned to you" className="pb-5">
        <SectionHeading
          title="Assigned to you"
          tone="quiet"
          count={assigned.length}
          action={
            assigned.length > 1 ? (
              <Button size="sm" variant="ghost" onClick={() => clear(assigned)}>
                Clear all
              </Button>
            ) : undefined
          }
        />
        <ul className={CARD}>
          {present.map(({ item: task, leaving, done: isDone }, index) => {
            const by = describeActor(task.assignedBy ?? "Someone");
            const actor = task.assignedBy ? users.find((user) => user.username === by.name) : undefined;
            const time = task.assignedAt
              ? formatRelativeTime(task.assignedAt, now)
              : task.assignedBy
                ? ""
                : "just now";
            const title = task.title ?? "Untitled task";
            return (
              <li key={task.id} data-task-id={task.id} inert={isDone}>
                <Collapse open={!leaving} appear={appear}>
                  <div
                    className={
                      index > 0
                        ? "flex min-h-9 items-center gap-x-2 border-t border-border px-2 py-1 @max-md/home:flex-wrap @max-md/home:items-start @max-md/home:gap-x-2.5 @max-md/home:p-3"
                        : "flex min-h-9 items-center gap-x-2 px-2 py-1 @max-md/home:flex-wrap @max-md/home:items-start @max-md/home:gap-x-2.5 @max-md/home:p-3"
                    }
                  >
                    <span className="flex w-5 shrink-0 justify-center text-ink-muted @max-md/home:mt-0.5 @max-md/home:h-5 @max-md/home:items-center">
                      {isDone ? (
                        <DoneMark />
                      ) : by.agent ? (
                        <span title={`Assigned by ${by.name} (agent)`}>
                          <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                        </span>
                      ) : task.assignedBy ? (
                        <Avatar
                          size="md"
                          user={{ id: actor?.id ?? task.assignedBy, username: by.name }}
                          label={`Assigned by ${by.name}`}
                        />
                      ) : (
                        <span className="h-1 w-1 rounded-full bg-border-strong" aria-hidden="true" />
                      )}
                    </span>
                    <div className="flex min-w-0 flex-1 items-center gap-2 @max-md/home:flex-col @max-md/home:items-start @max-md/home:gap-0.5">
                      <button
                        type="button"
                        title={title}
                        onClick={() => open(task)}
                        className="min-w-0 max-w-full shrink truncate cursor-pointer rounded-[var(--radius-sm)] text-left text-sm font-medium text-ink hover:underline hover:underline-offset-2 pointer-coarse:min-h-[var(--tb-hit-sm)] pointer-coarse:text-[length:var(--tb-text-body)] @max-md/home:line-clamp-2 @max-md/home:whitespace-normal"
                      >
                        {title}
                      </button>
                      <span className="shrink-0 text-xs whitespace-nowrap text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)] @max-md/home:hidden">
                        by {by.name}
                      </span>
                      <span className="ml-auto shrink-0 text-xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)] @max-md/home:hidden">
                        {task.identifier}
                      </span>
                      <span className="shrink-0 text-xs whitespace-nowrap tabular-nums text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)] @max-md/home:hidden">
                        {time}
                      </span>
                      <span className="text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)] @md/home:hidden">
                        Assigned by {by.name}
                        {time ? ` · ${time}` : ""}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 @max-md/home:mt-2.5 @max-md/home:w-full @max-md/home:gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        className={`${PILL} @max-md/home:bg-surface-active`}
                        onClick={() => clear([task])}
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
      </section>
    </Collapse>
  );
}
