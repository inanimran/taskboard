import {
  type Announcements,
  closestCenter,
  DndContext,
  type DragEndEvent,
  PointerSensor,
  TouchSensor,
  type UniqueIdentifier,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Link, useRouterState } from "@tanstack/react-router";
import type { BoardListResult } from "@taskboard/client";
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
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useBoards, useDayRing, useReorderBoards, useUnseen } from "../api/hooks";
import { reorderBoardIds } from "../api/hooks/boards";
import { cn } from "../lib/cn";
import type { DayRingState } from "../lib/dayRing";
import { useTheme } from "../lib/theme";
import { useCoarsePointer } from "../lib/useMediaQuery";
import { useWorkspaceParams } from "../lib/workspace";
import { Button, Dialog, DialogDrawerContent, Tooltip } from "../ui";
import { DayRing } from "./DayRing";
import {
  CompactSwitcher,
  DrawerSwitcher,
  DrawerWorkspaces,
  SidebarSwitcher,
  type SwitcherActions,
  useSwitcher,
} from "./WorkspaceSwitcher";

export interface SidebarProps extends SwitcherActions {
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onOpenNewBoard: () => void;
  inert?: boolean;
}

export function Sidebar({
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  onOpenNewBoard,
  inert = false,
  workspaces,
  onNewWorkspace,
  onArchivedWorkspaces,
}: SidebarProps) {
  const switcher = { workspaces, onNewWorkspace, onArchivedWorkspaces };
  const { several, hasMenu } = useSwitcher(workspaces);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const { data: boards = [], isLoading: boardsLoading } = useBoards();
  const unseen = useUnseen();
  const ring = useDayRing();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  /** What follows the workspace in the address: "" on Home. */
  const page = pathname.split("/").slice(2).join("/");
  const { mode, resolved, cycleMode } = useTheme();

  useEffect(() => {
    if (!mobileOpen) setSwitcherOpen(false);
  }, [mobileOpen]);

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
        {!isCompact &&
          (isMobile && hasMenu ? (
            <DrawerSwitcher
              ring={ring}
              open={switcherOpen}
              onOpenChange={setSwitcherOpen}
              workspaces={workspaces}
            />
          ) : (
            <SidebarSwitcher ring={ring} {...switcher} />
          ))}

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

      {isMobile && switcherOpen && (
        <DrawerWorkspaces
          workspaces={workspaces}
          onDone={onCloseMobile}
          onNewWorkspace={onNewWorkspace}
          onArchivedWorkspaces={onArchivedWorkspaces}
        />
      )}

      {/* Primary navigation */}
      <nav aria-label="Main navigation" className="tb-scroll-thin flex-1 overflow-y-auto px-2 py-2">
        {isCompact && hasMenu && <CompactSwitcher ring={ring} {...switcher} />}
        <div className="space-y-0.5">
          <NavItem
            to="/$workspaceSlug"
            active={page === ""}
            icon={
              <Home
                className="h-4 w-4 shrink-0 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
                aria-hidden="true"
              />
            }
            label="Home"
            ring={several ? ring : undefined}
            compact={isCompact}
            onClick={isMobile ? onCloseMobile : undefined}
          />
          <NavItem
            to="/$workspaceSlug/calendar"
            active={page === "calendar"}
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
            to="/$workspaceSlug/activity"
            active={page === "activity"}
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
            ) : boards.length === 0 ? (
              !isCompact && (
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
              )
            ) : (
              <BoardRows
                boards={boards}
                page={page}
                isCompact={isCompact}
                isMobile={isMobile}
                onCloseMobile={onCloseMobile}
              />
            )}
          </div>
        </div>
      </nav>

      {/* Bottom utilities */}
      <div className="border-t border-border px-2 py-2 space-y-0.5 pointer-coarse:pb-[max(8px,env(safe-area-inset-bottom))]">
        <NavItem
          to="/$workspaceSlug/trash"
          active={page === "trash"}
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
          to="/$workspaceSlug/settings"
          active={page === "settings" || page.startsWith("settings/")}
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
        <Dialog
          open={mobileOpen}
          onOpenChange={(open) => {
            if (!open) onCloseMobile();
          }}
        >
          <DialogDrawerContent
            aria-label="Mobile navigation"
            inert={inert}
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            {renderContent(false, true)}
          </DialogDrawerContent>
        </Dialog>
      )}
    </>
  );
}

function BoardRows({
  boards,
  page,
  isCompact,
  isMobile,
  onCloseMobile,
}: {
  boards: BoardListResult;
  page: string;
  isCompact: boolean;
  isMobile: boolean;
  onCloseMobile: () => void;
}) {
  const reorder = useReorderBoards();
  const coarse = useCoarsePointer();
  const pointer = useSensor(PointerSensor, { activationConstraint: { distance: 5 } });
  const touch = useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } });
  const sensors = useSensors(...(coarse ? [touch] : [pointer]));
  const sortable = !isCompact && boards.length > 1;

  const nameOf = (id: UniqueIdentifier) => boards.find((board) => board.id === id)?.name ?? "Board";
  const positionOf = (id: UniqueIdentifier) => boards.findIndex((board) => board.id === id) + 1;
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${nameOf(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over
        ? `${nameOf(active.id)} is over position ${positionOf(over.id)} of ${boards.length}.`
        : `${nameOf(active.id)} is no longer over a drop target.`,
    onDragEnd: ({ active, over }) =>
      over
        ? `${nameOf(active.id)} dropped at position ${positionOf(over.id)} of ${boards.length}.`
        : `${nameOf(active.id)} dropped. It stays where it was.`,
    onDragCancel: ({ active }) => `Moving ${nameOf(active.id)} was cancelled. It returned to where it was.`,
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const next = reorderBoardIds(boards, String(active.id), over ? String(over.id) : null);
    if (next) reorder.mutate(next);
  };

  if (isCompact) {
    return (
      <div className="space-y-0.5">
        {boards.map((board) => (
          <CompactBoardRow
            key={board.id}
            board={board}
            page={page}
            isMobile={isMobile}
            onCloseMobile={onCloseMobile}
          />
        ))}
      </div>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={onDragEnd}
      accessibility={{ announcements }}
    >
      <SortableContext items={boards.map((board) => board.id)} strategy={verticalListSortingStrategy}>
        <div className="space-y-0.5">
          {boards.map((board) => (
            <SortableBoardRow
              key={board.id}
              board={board}
              page={page}
              isMobile={isMobile}
              onCloseMobile={onCloseMobile}
              dragDisabled={!sortable}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}

function CompactBoardRow({
  board,
  page,
  isMobile,
  onCloseMobile,
}: {
  board: BoardListResult[number];
  page: string;
  isMobile: boolean;
  onCloseMobile: () => void;
}) {
  const workspace = useWorkspaceParams();
  return (
    <Tooltip content={`${board.name} (${board.key})`} side="right">
      <Link
        to="/$workspaceSlug/boards/$boardId"
        params={{ ...workspace, boardId: board.id }}
        onClick={isMobile ? onCloseMobile : undefined}
        className={boardRowClass(page === `boards/${board.id}`, true)}
      >
        <BoardRowContent board={board} compact />
      </Link>
    </Tooltip>
  );
}

function SortableBoardRow({
  board,
  page,
  isMobile,
  onCloseMobile,
  dragDisabled,
}: {
  board: BoardListResult[number];
  page: string;
  isMobile: boolean;
  onCloseMobile: () => void;
  dragDisabled: boolean;
}) {
  const workspace = useWorkspaceParams();
  const active = page === `boards/${board.id}`;
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: board.id,
    disabled: dragDisabled,
  });
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const suppressClick = useRef(false);

  const setNode = useCallback(
    (node: HTMLDivElement | null) => {
      nodeRef.current = node;
      setNodeRef(node);
    },
    [setNodeRef],
  );

  useEffect(() => {
    if (dragDisabled) return;
    const onClick = (event: MouseEvent) => {
      if (!suppressClick.current) return;
      suppressClick.current = false;
      if (event.target instanceof Node && nodeRef.current?.contains(event.target)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [dragDisabled]);

  useLayoutEffect(() => {
    if (isDragging) {
      suppressClick.current = true;
      return;
    }
    if (!suppressClick.current) return;
    const timer = window.setTimeout(() => {
      suppressClick.current = false;
    }, 100);
    return () => window.clearTimeout(timer);
  }, [isDragging]);

  return (
    <div
      ref={setNode}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...(dragDisabled ? {} : listeners)}
      className={cn(
        "touch-manipulation",
        !dragDisabled && "select-none [-webkit-touch-callout:none]",
        isDragging && "opacity-40",
      )}
    >
      <Link
        to="/$workspaceSlug/boards/$boardId"
        params={{ ...workspace, boardId: board.id }}
        onClick={(event) => {
          if (suppressClick.current) {
            suppressClick.current = false;
            event.preventDefault();
            return;
          }
          if (isMobile) onCloseMobile();
        }}
        className={boardRowClass(active, false)}
      >
        <BoardRowContent board={board} compact={false} />
      </Link>
    </div>
  );
}

function boardRowClass(active: boolean, compact: boolean): string {
  return cn(
    "flex h-7 items-center gap-2 rounded-[var(--radius-md)] text-sm transition-colors pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-3 pointer-coarse:text-[length:var(--tb-text-body)]",
    compact ? "justify-center" : "px-2 pointer-coarse:px-3",
    active
      ? "bg-surface-active font-medium text-ink"
      : "text-ink-secondary hover:bg-surface-hover hover:text-ink",
  );
}

function BoardRowContent({ board, compact }: { board: BoardListResult[number]; compact: boolean }) {
  return (
    <>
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
      {!compact && (
        <>
          <span className="min-w-0 flex-1 truncate">{board.name}</span>
          {board.openCount > 0 && (
            <span className="text-2xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
              {board.openCount}
            </span>
          )}
        </>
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
  ring,
  compact,
  onClick,
}: {
  to:
    | "/$workspaceSlug"
    | "/$workspaceSlug/calendar"
    | "/$workspaceSlug/activity"
    | "/$workspaceSlug/trash"
    | "/$workspaceSlug/settings";
  active: boolean;
  icon: React.ReactNode;
  label: string;
  /** How many things in there have not been seen yet. */
  unseen?: number;
  /** The day ring, where the workspace's own mark has taken its place at the top. */
  ring?: DayRingState | undefined;
  compact: boolean;
  onClick?: () => void;
}) {
  const params = useWorkspaceParams();
  const link = (
    <Link
      to={to}
      params={params}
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
      {!compact && ring && <DayRing day={ring} />}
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
      <Tooltip
        content={
          ring ? (
            <span className="inline-flex items-center gap-1.5">
              {label}
              <DayRing day={ring} />
            </span>
          ) : (
            label
          )
        }
        side="right"
      >
        {link}
      </Tooltip>
    );
  }
  return link;
}
