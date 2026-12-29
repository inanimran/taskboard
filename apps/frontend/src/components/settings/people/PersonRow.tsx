import type { UserRole } from "@taskboard/client";
import type { ReactNode } from "react";
import { cn } from "../../../lib/cn";
import { type PersonLike, roleLabel } from "../../../lib/peopleLogic";
import { Badge, Tooltip } from "../../../ui";
import type { RowTime } from "./PeopleRoster";

function RoleText({ role, className }: { role: UserRole; className?: string }) {
  if (role === "owner") {
    return (
      <Badge variant="neutral" className={cn("text-ink!", className)}>
        Owner
      </Badge>
    );
  }
  return (
    <span className={cn("text-xs", role === "admin" ? "text-ink-secondary" : "text-ink-muted", className)}>
      {roleLabel(role)}
    </span>
  );
}

function OpenTasksCount({
  username,
  count,
  onOpen,
  className,
}: {
  username: string;
  count: number;
  /** Null for who may not reassign them. */
  onOpen: (() => void) | null;
  className?: string;
}) {
  const label = `${count} open ${count === 1 ? "task" : "tasks"}`;
  const title = `${username} still has ${count} open ${count === 1 ? "task" : "tasks"}. They stay with ${username} until someone reassigns them.`;
  if (!onOpen) {
    return (
      <span
        className={cn(
          "shrink-0 text-xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]",
          className,
        )}
        title={title}
      >
        {label}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={onOpen}
      title={title}
      className={cn(
        "shrink-0 cursor-pointer rounded-[var(--radius-sm)] text-xs tabular-nums text-ink-secondary underline decoration-border-strong underline-offset-2 outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/30 pointer-coarse:min-h-[var(--tb-hit-sm)] pointer-coarse:text-[length:var(--tb-text-secondary)]",
        className,
      )}
    >
      {label}
    </button>
  );
}

export function PersonRow({
  person: user,
  isSelf,
  wideRole,
  time,
  openTasks,
  menuOf,
  highlighted,
}: {
  person: PersonLike;
  isSelf: boolean;
  wideRole: boolean;
  time: RowTime;
  openTasks: { count: number; onOpen: (() => void) | null } | null;
  /** The row's menu, or nothing for a person one cannot manage. */
  menuOf: (className?: string) => ReactNode;
  highlighted: boolean;
}) {
  const tasks = user.disabled && openTasks && openTasks.count > 0 ? openTasks : null;
  return (
    <li className={cn("relative", highlighted && "tb-row-settled")}>
      {/* Desktop / tablet row */}
      <div className="hidden items-center gap-3 px-4 py-2 transition-colors hover:bg-surface-hover/50 sm:flex pointer-coarse:min-h-[var(--tb-row-h)]">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn(
                "truncate text-sm font-medium pointer-coarse:text-[length:var(--tb-text-body)]",
                user.disabled ? "text-ink-muted" : "text-ink",
              )}
              title={user.username}
            >
              {user.username}
            </span>
            {isSelf && (
              <span className="shrink-0 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                (you)
              </span>
            )}
            {user.disabled && <Badge variant="neutral">Turned off</Badge>}
            {tasks && <OpenTasksCount username={user.username} {...tasks} />}
          </div>
          <div
            className="truncate text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]"
            title={user.email}
          >
            {user.email}
          </div>
        </div>
        <div className={cn("shrink-0", wideRole ? "w-24" : "w-20")}>
          <RoleText role={user.role} />
        </div>
        <div className="w-24 shrink-0 text-right text-xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
          {time.exact ? (
            <Tooltip content={time.exact}>
              <span>{time.short}</span>
            </Tooltip>
          ) : (
            time.short
          )}
        </div>
        <div className="flex w-7 shrink-0 justify-end pointer-coarse:w-11">{menuOf()}</div>
      </div>

      {/* Phone row */}
      <div className="px-3 py-3 sm:hidden pointer-coarse:min-h-[var(--tb-row-h)]">
        <div className="flex min-h-6 items-center justify-between gap-2 pointer-coarse:min-h-[var(--tb-control-h)]">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <span
              className={cn(
                "truncate text-sm font-medium pointer-coarse:text-[length:var(--tb-text-body)]",
                user.disabled ? "text-ink-muted" : "text-ink",
              )}
              title={user.username}
            >
              {user.username}
            </span>
            {isSelf && (
              <span className="shrink-0 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                (you)
              </span>
            )}
            {user.disabled && <Badge variant="neutral">Turned off</Badge>}
          </div>
          {menuOf("-mr-2")}
        </div>
        <div
          className="truncate text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]"
          title={user.email}
        >
          {user.email}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
          <span className={user.role === "owner" ? "font-medium text-ink" : undefined}>
            {roleLabel(user.role)}
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">{time.phone}</span>
          {tasks && (
            <>
              <span aria-hidden="true">·</span>
              <OpenTasksCount username={user.username} {...tasks} />
            </>
          )}
        </div>
      </div>
    </li>
  );
}
