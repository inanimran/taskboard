import { Link, useRouterState } from "@tanstack/react-router";
import {
  Activity,
  Calendar,
  FolderKanban,
  Home,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Settings,
  Star,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { useBoards, useDayRing, useUnseen } from "../api/hooks";
import { APP_NAME } from "../lib/appName";
import { cn } from "../lib/cn";
import { useTheme } from "../lib/theme";
import { Button, Tooltip } from "../ui";
import { DayRing } from "./DayRing";

export interface SidebarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onOpenNewBoard: () => void;
  inert?: boolean;
  /** The server cannot be reached; keep cached boards but do not offer to create one. */
  offline?: boolean;
}

export function Sidebar({
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  onOpenNewBoard,
  inert = false,
  offline = false,
}: SidebarProps) {
  const { data: boards = [], isLoading: boardsLoading } = useBoards();
  const unseen = useUnseen();
  const ring = useDayRing();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { mode, resolved, cycleMode } = useTheme();

  const sortedBoards = [...boards].sort((a, b) => Number(b.starred) - Number(a.starred));

  const themeIcon =
    mode === "dark" ? (
      <Moon
        className="h-4 w-4 shrink-0 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
        aria-hidden="true"
      />
    ) : mode === "light" ? (
      <Sun
        className="h-4 w-4 shrink-0 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
        aria-hidden="true"
      />
    ) : (
      <Monitor
        className="h-4 w-4 shrink-0 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
        aria-hidden="true"
      />
    );

  const resolvedLabel = resolved === "dark" ? "Dark" : "Light";
  const themeLabel = mode === "system" ? `Theme: ${resolvedLabel} (system)` : `Theme: ${resolvedLabel}`;

  const renderContent = (isCompact: boolean, isMobile: boolean) => (
    <div className="flex h-full flex-col bg-rail text-ink">
      {/* Header */}
      <div
        className={cn(
          "flex h-11 shrink-0 items-center border-b border-border px-3 pointer-coarse:h-[calc(var(--tb-bar-h)+env(safe-area-inset-top))] pointer-coarse:pt-[env(safe-area-inset-top)] pointer-coarse:pr-1",
          isCompact ? "justify-center" : "justify-between",
        )}
      >
        {!isCompact && (
          <Link
            to="/"
            onClick={isMobile ? onCloseMobile : undefined}
            className="flex min-w-0 items-center gap-2 rounded-[var(--radius-md)] px-1 py-0.5 text-base font-semibold tracking-tight text-ink hover:text-accent pointer-coarse:min-h-[var(--tb-control-h)] pointer-coarse:gap-2.5 pointer-coarse:text-[length:var(--tb-text-heading)]"
          >
            <DayRing day={ring} />
            <span className="truncate" title={APP_NAME}>
              {APP_NAME}
            </span>
          </Link>
        )}

        {isMobile ? (
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            aria-label="Close navigation menu"
            onClick={onCloseMobile}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        ) : (
          <Tooltip content={isCompact ? "Expand sidebar" : "Collapse sidebar"} side="right">
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              aria-label={isCompact ? "Expand sidebar" : "Collapse sidebar"}
              onClick={onToggleCollapse}
            >
              {isCompact ? (
                <PanelLeftOpen className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <PanelLeftClose className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </Button>
          </Tooltip>
        )}
      </div>

      {/* Primary navigation */}
      <nav aria-label="Main navigation" className="tb-scroll-thin flex-1 overflow-y-auto px-2 py-2">
        <div className="space-y-0.5">
          <NavItem
            to="/"
            active={pathname === "/"}
            icon={
              <Home
                className="h-4 w-4 shrink-0 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
                aria-hidden="true"
              />
            }
            label="Home"
            compact={isCompact}
            onClick={isMobile ? onCloseMobile : undefined}
          />
          <NavItem
            to="/calendar"
            active={pathname === "/calendar"}
            icon={
              <Calendar
                className="h-4 w-4 shrink-0 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
                aria-hidden="true"
              />
            }
            label="Calendar"
            compact={isCompact}
            onClick={isMobile ? onCloseMobile : undefined}
          />
          <NavItem
            to="/activity"
            active={pathname === "/activity"}
            icon={
              <Activity
                className="h-4 w-4 shrink-0 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
                aria-hidden="true"
              />
            }
            label="Activity"
            unseen={unseen?.count}
            compact={isCompact}
            onClick={isMobile ? onCloseMobile : undefined}
          />
        </div>

        {/* Boards */}
        <div className="mt-4">
          <div
            className={cn("mb-1 flex items-center px-2", isCompact ? "justify-center" : "justify-between")}
          >
            {!isCompact && (
              <span className="text-2xs font-medium uppercase tracking-wider text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                Boards
              </span>
            )}
            <Tooltip content="New board" side="right">
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                aria-label="New board"
                onClick={() => {
                  if (isMobile) onCloseMobile();
                  onOpenNewBoard();
                }}
                // Puts the plus itself, not its hit area, on the right edge of the counts below.
                className={cn("text-ink-muted hover:text-ink", !isCompact && "-mr-2 pointer-coarse:mr-0")}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </Tooltip>
          </div>

          <div className="space-y-0.5">
            {boardsLoading ? (
              <div className="px-2 py-1.5 text-xs text-ink-muted">{isCompact ? "…" : "Loading boards…"}</div>
            ) : sortedBoards.length === 0 ? (
              !isCompact &&
              (offline ? (
                <div className="px-2 py-1.5 text-xs text-ink-muted">Boards unavailable</div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    if (isMobile) onCloseMobile();
                    onOpenNewBoard();
                  }}
                  className="flex h-7 w-full items-center gap-2 rounded-[var(--radius-md)] px-2 text-sm text-ink-muted hover:bg-surface-hover hover:text-ink cursor-pointer pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-3 pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]"
                >
                  <Plus
                    className="h-4 w-4 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
                    aria-hidden="true"
                  />
                  <span>Create your first board</span>
                </button>
              ))
            ) : (
              sortedBoards.map((board) => {
                const target = `/boards/${board.id}`;
                const active = pathname === target;
                const item = (
                  <Link
                    key={board.id}
                    to="/boards/$boardId"
                    params={{ boardId: board.id }}
                    onClick={isMobile ? onCloseMobile : undefined}
                    className={cn(
                      "flex h-7 items-center gap-2 rounded-[var(--radius-md)] text-sm transition-colors pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-3 pointer-coarse:text-[length:var(--tb-text-body)]",
                      isCompact ? "justify-center" : "px-2 pointer-coarse:px-3",
                      active
                        ? "bg-surface-active font-medium text-ink"
                        : "text-ink-secondary hover:bg-surface-hover hover:text-ink",
                    )}
                  >
                    {board.starred ? (
                      <Star
                        className="h-4 w-4 shrink-0 fill-star text-star pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
                        aria-hidden="true"
                      />
                    ) : (
                      <FolderKanban
                        className="h-4 w-4 shrink-0 text-ink-muted pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
                        aria-hidden="true"
                      />
                    )}
                    {!isCompact && (
                      <>
                        <span className="min-w-0 flex-1 truncate">{board.name}</span>
                        {board.openCount > 0 && (
                          <span className="text-2xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                            {board.openCount}
                          </span>
                        )}
                      </>
                    )}
                  </Link>
                );

                return isCompact ? (
                  <Tooltip key={board.id} content={`${board.name} (${board.key})`} side="right">
                    {item}
                  </Tooltip>
                ) : (
                  item
                );
              })
            )}
          </div>
        </div>
      </nav>

      {/* Bottom utilities */}
      <div className="border-t border-border px-2 py-2 space-y-0.5 pointer-coarse:pb-[max(8px,env(safe-area-inset-bottom))]">
        <NavItem
          to="/trash"
          active={pathname === "/trash"}
          icon={
            <Trash2
              className="h-4 w-4 shrink-0 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
              aria-hidden="true"
            />
          }
          label="Trash"
          compact={isCompact}
          onClick={isMobile ? onCloseMobile : undefined}
        />
        <NavItem
          to="/settings"
          active={pathname === "/settings"}
          icon={
            <Settings
              className="h-4 w-4 shrink-0 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
              aria-hidden="true"
            />
          }
          label="Settings"
          compact={isCompact}
          onClick={isMobile ? onCloseMobile : undefined}
        />
        {isCompact ? (
          <Tooltip content={themeLabel} side="right">
            <button
              type="button"
              aria-label={themeLabel}
              onClick={cycleMode}
              className="flex h-7 w-full items-center justify-center rounded-[var(--radius-md)] text-ink-secondary hover:bg-surface-hover hover:text-ink cursor-pointer pointer-coarse:h-[var(--tb-row-h)]"
            >
              {themeIcon}
            </button>
          </Tooltip>
        ) : (
          <button
            type="button"
            onClick={cycleMode}
            className="flex h-7 w-full items-center gap-2 rounded-[var(--radius-md)] px-2 text-sm text-ink-secondary hover:bg-surface-hover hover:text-ink cursor-pointer pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-3 pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]"
          >
            {themeIcon}
            <span className="truncate">{themeLabel}</span>
          </button>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop sidebar */}
      <aside
        aria-label="Sidebar"
        inert={inert}
        className={cn(
          "hidden md:flex md:shrink-0 md:flex-col border-r border-border",
          collapsed ? "w-12" : "w-50",
        )}
      >
        {renderContent(collapsed, false)}
      </aside>

      {/* Mobile drawer (< 768px) */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden" inert={inert}>
          <div
            aria-hidden="true"
            data-state="open"
            onClick={onCloseMobile}
            className="tb-overlay-anim fixed inset-0 bg-black/40"
          />
          <aside
            data-tb-overlay="true"
            data-state="open"
            aria-label="Mobile navigation"
            className="tb-drawer-in relative z-10 flex w-54 max-w-[85vw] flex-col border-r border-border bg-rail pointer-coarse:w-[var(--tb-drawer-w)] pointer-coarse:pl-[env(safe-area-inset-left)]"
          >
            {renderContent(false, true)}
          </aside>
        </div>
      )}
    </>
  );
}

function NavItem({
  to,
  active,
  icon,
  label,
  unseen = 0,
  compact,
  onClick,
}: {
  to: "/" | "/calendar" | "/activity" | "/trash" | "/settings";
  active: boolean;
  icon: React.ReactNode;
  label: string;
  /** How many things in there have not been seen yet. */
  unseen?: number;
  compact: boolean;
  onClick?: () => void;
}) {
  const link = (
    <Link
      to={to}
      onClick={onClick}
      className={cn(
        "flex h-7 items-center gap-2 rounded-[var(--radius-md)] text-sm transition-colors pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-3 pointer-coarse:text-[length:var(--tb-text-body)]",
        compact ? "justify-center" : "px-2 pointer-coarse:px-3",
        active
          ? "bg-surface-active font-medium text-ink"
          : "text-ink-secondary hover:bg-surface-hover hover:text-ink",
      )}
    >
      {compact && unseen > 0 ? (
        <span className="relative">
          {icon}
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-accent"
          />
        </span>
      ) : (
        icon
      )}
      {!compact && <span className="min-w-0 flex-1 truncate">{label}</span>}
      {unseen > 0 && (
        <span
          className={
            compact
              ? "sr-only"
              : "text-2xs font-medium tabular-nums text-accent pointer-coarse:text-[length:var(--tb-text-secondary)]"
          }
        >
          {unseen > 99 ? "99+" : unseen}
          <span className="sr-only"> not seen yet</span>
        </span>
      )}
    </Link>
  );

  if (compact) {
    return (
      <Tooltip content={label} side="right">
        {link}
      </Tooltip>
    );
  }
  return link;
}
