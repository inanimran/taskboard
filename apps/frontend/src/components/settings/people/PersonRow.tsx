import type { AdminUser, UserRole } from "@taskboard/client";
import { useSettings } from "../../../api/hooks";
import { cn } from "../../../lib/cn";
import { formatDateTime, formatRelativeTime, safeTimezone, timeFormatOf } from "../../../lib/date";
import { type PersonActions, roleLabel } from "../../../lib/peopleLogic";
import { Badge, Tooltip } from "../../../ui";
import { PersonMenu, type PersonMenuHandlers } from "./PersonMenu";

/** Empty when the server leaves it out: only who manages accounts sees when one was last used. */
function lastActiveText(lastActivityAt: string | null | undefined): string {
  if (lastActivityAt === undefined) return "";
  return lastActivityAt ? formatRelativeTime(lastActivityAt) : "Never";
}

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
  user,
  canOpen,
  onOpen,
  className,
}: {
  user: AdminUser;
  canOpen: boolean;
  onOpen: () => void;
  className?: string;
}) {
  const count = user.openTasks ?? 0;
  const label = `${count} open ${count === 1 ? "task" : "tasks"}`;
  const title = `${user.username} still has ${count} open ${count === 1 ? "task" : "tasks"}. They stay with ${user.username} until someone reassigns them.`;
  if (!canOpen) {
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
  user,
  isSelf,
  actions,
  keyCount,
  handlers,
  highlighted,
}: {
  user: AdminUser;
  isSelf: boolean;
  actions: PersonActions | null;
  keyCount: number;
  handlers: PersonMenuHandlers;
  highlighted: boolean;
}) {
  const { data: settings } = useSettings();
  const tz = safeTimezone(settings?.personal.timezone);
  const timeFormat = timeFormatOf(settings?.personal.timeFormat);
  const exact = user.lastActivityAt ? formatDateTime(user.lastActivityAt, tz, timeFormat) : undefined;
  const relatable = lastActiveText(user.lastActivityAt);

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
            {user.disabled && (user.openTasks ?? 0) > 0 && (
              <OpenTasksCount
                user={user}
                canOpen={Boolean(actions && handlers.onOpenTasks)}
                onOpen={() => handlers.onOpenTasks?.(user)}
              />
            )}
          </div>
          <div
            className="truncate text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]"
            title={user.email}
          >
            {user.email}
          </div>
        </div>
        <div className="w-20 shrink-0">
          <RoleText role={user.role} />
        </div>
        <div className="w-24 shrink-0 text-right text-xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
          {exact ? (
            <Tooltip content={exact}>
              <span>{relatable}</span>
            </Tooltip>
          ) : (
            relatable
          )}
        </div>
        <div className="flex w-7 shrink-0 justify-end pointer-coarse:w-11">
          {actions && <PersonMenu user={user} actions={actions} keyCount={keyCount} handlers={handlers} />}
        </div>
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
          {actions && (
            <PersonMenu
              user={user}
              actions={actions}
              keyCount={keyCount}
              handlers={handlers}
              className="-mr-2"
            />
          )}
        </div>
        <div
          className="truncate text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]"
          title={user.email}
        >
          {user.email}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
          {user.role === "owner" ? (
            <span className="font-medium text-ink">Owner</span>
          ) : (
            <span>{roleLabel(user.role)}</span>
          )}
          {user.lastActivityAt !== undefined && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {user.lastActivityAt ? `Active ${relatable}` : "Never active"}
              </span>
            </>
          )}
          {user.disabled && (user.openTasks ?? 0) > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <OpenTasksCount
                user={user}
                canOpen={Boolean(actions && handlers.onOpenTasks)}
                onOpen={() => handlers.onOpenTasks?.(user)}
              />
            </>
          )}
        </div>
      </div>
    </li>
  );
}
