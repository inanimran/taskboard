import { useQueries, useQueryClient } from "@tanstack/react-query";
import type { BoardStage, Task } from "@taskboard/client";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useBoards, useTasks } from "../../api/hooks";
import { stagesQuery } from "../../api/queries";
import { scopeOf } from "../../api/scope";
import { cn } from "../../lib/cn";
import { collectAllCachedTasks, readRecentTaskOrder } from "../../lib/mentionStore";
import { rankMentionTasks } from "../../lib/mentions";
import { matchRanges } from "../paletteRanking";
import { StageIcon } from "../StageIcon";
import type { CaretAnchorRect } from "./textareaCaret";

const EDGE_PAD = 8;
const SIDE_OFFSET = 6;
const MAX_WIDTH = 340;
const ROW_HEIGHT = 28;
const ROW_GAP = 2;
const MAX_ROWS = 8;
const LIST_PAD_BOTTOM = 8;

function Highlighted({ text, query }: { text: string; query: string }) {
  const ranges = matchRanges(text, query);
  if (ranges.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((range) => {
    if (range.start > cursor) parts.push(text.slice(cursor, range.start));
    parts.push(
      <strong key={range.start} className="font-semibold">
        {text.slice(range.start, range.end)}
      </strong>,
    );
    cursor = range.end;
  });
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

export function useMentionCandidates({
  open,
  query,
  currentBoardId,
  currentTaskId,
}: {
  open: boolean;
  query: string;
  currentBoardId?: string;
  currentTaskId?: string;
}) {
  const qc = useQueryClient();
  const trimmed = query.trim();
  const [debouncedQuery, setDebouncedQuery] = useState(trimmed);

  useEffect(() => {
    if (!open) {
      setDebouncedQuery("");
      return;
    }
    if (!trimmed) {
      setDebouncedQuery("");
      return;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(trimmed), 150);
    return () => window.clearTimeout(timer);
  }, [open, trimmed]);

  const { data: initialList } = useTasks(
    { status: "all", limit: 50 },
    { enabled: open && trimmed.length === 0 },
  );
  const { data: searchList, isFetching: isSearching } = useTasks(
    { q: debouncedQuery, status: "all", limit: 25 },
    { enabled: open && debouncedQuery.length > 0 },
  );

  // Snapshot recents once per open so ranking doesn't jitter mid-typing.
  const recentOrder = useMemo(
    () => (open ? readRecentTaskOrder(scopeOf(qc).key) : new Map<string, number>()),
    [open, qc],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: recompute when server results arrive
  const cachedTasks = useMemo(() => {
    if (!open) return [];
    return collectAllCachedTasks(qc);
  }, [open, qc, initialList?.tasks, searchList?.tasks]);

  const tasks = useMemo(() => {
    if (!open) return [];
    const byId = new Map<string, Task>();
    for (const task of cachedTasks) byId.set(task.id, task);
    if (initialList?.tasks) {
      for (const task of initialList.tasks) {
        if (!byId.has(task.id)) byId.set(task.id, task);
      }
    }
    if (debouncedQuery === trimmed && searchList?.tasks) {
      for (const task of searchList.tasks) {
        if (!byId.has(task.id)) byId.set(task.id, task);
      }
    }
    return rankMentionTasks([...byId.values()], trimmed, {
      currentBoardId,
      currentTaskId,
      recentOrder,
      limit: 50,
    });
  }, [
    open,
    cachedTasks,
    initialList?.tasks,
    searchList?.tasks,
    debouncedQuery,
    trimmed,
    currentBoardId,
    currentTaskId,
    recentOrder,
  ]);

  const pendingServer = open && trimmed.length > 0 && (debouncedQuery !== trimmed || isSearching);
  return { tasks, pendingServer };
}

export interface MentionMenuProps {
  open: boolean;
  listId: string;
  query: string;
  tasks: readonly Task[];
  activeIndex: number;
  anchorRect: CaretAnchorRect | null;
  currentBoardId?: string;
  onHover: (index: number) => void;
  onPick: (task: Task) => void;
}

type MenuPlacement = {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
  listMaxHeight: number;
};

function computePlacement(anchor: CaretAnchorRect, itemCount: number): MenuPlacement {
  const coarse = typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;
  const rowHeight = coarse ? 44 : ROW_HEIGHT;
  const rowStep = rowHeight + ROW_GAP;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.min(MAX_WIDTH, vw - EDGE_PAD * 2);
  const left = Math.max(EDGE_PAD, Math.min(anchor.left, vw - width - EDGE_PAD));

  const spaceBelow = vh - anchor.bottom - SIDE_OFFSET - EDGE_PAD;
  const spaceAbove = anchor.top - SIDE_OFFSET - EDGE_PAD;
  const targetRows = Math.min(MAX_ROWS, Math.max(1, itemCount));

  // Container has 8px top + 8px bottom padding; N rows occupy N*rowHeight + (N-1)*2.
  const rowsFit = (space: number) => Math.max(1, Math.min(MAX_ROWS, Math.floor((space - 14) / rowStep)));
  const rowsBelow = rowsFit(spaceBelow);
  const rowsAbove = rowsFit(spaceAbove);

  const openBelow = spaceBelow >= Math.min(targetRows, 4) * rowStep + 14 || spaceBelow >= spaceAbove;
  const visibleRows = openBelow ? rowsBelow : rowsAbove;
  const listMaxHeight = visibleRows * rowStep - ROW_GAP + LIST_PAD_BOTTOM;

  return openBelow
    ? { left, width, top: Math.round(anchor.bottom + SIDE_OFFSET), listMaxHeight }
    : { left, width, bottom: Math.round(vh - anchor.top + SIDE_OFFSET), listMaxHeight };
}

/**
 * Shared `@` mention picker menu: opens at the cursor, flips near viewport edges without covering
 * the line being written, shows up to eight whole 28px rows with the 8px right-edge scrollbar.
 */
export function MentionMenu({
  open,
  listId,
  query,
  tasks,
  activeIndex,
  anchorRect,
  currentBoardId,
  onHover,
  onPick,
}: MentionMenuProps) {
  const { data: boards = [] } = useBoards();
  const boardNames = useMemo(() => new Map(boards.map((b) => [b.id, b.name])), [boards]);

  const boardIds = useMemo(
    () => (open ? [...new Set(tasks.map((task) => task.boardId))] : []),
    [open, tasks],
  );
  const stageQueries = useQueries({
    queries: boardIds.map((boardId) => ({ ...stagesQuery(boardId), enabled: open })),
  });
  const stagesByBoard = useMemo(() => {
    const map = new Map<string, BoardStage[]>();
    boardIds.forEach((boardId, index) => {
      const data = stageQueries[index]?.data;
      if (data) map.set(boardId, data);
    });
    return map;
  }, [boardIds, stageQueries]);

  const [placement, setPlacement] = useState<MenuPlacement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef(new Map<number, HTMLButtonElement>());

  // Keep focus in the textarea/editor when clicking padding or scrollbar of the floating menu.
  useEffect(() => {
    const el = menuRef.current;
    if (!open || !el) return;
    const prevent = (event: MouseEvent) => event.preventDefault();
    el.addEventListener("mousedown", prevent);
    return () => el.removeEventListener("mousedown", prevent);
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !anchorRect) {
      setPlacement(null);
      return;
    }
    const update = () => setPlacement(computePlacement(anchorRect, tasks.length));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open, anchorRect, tasks.length]);

  useEffect(() => {
    if (!open) return;
    const row = rowRefs.current.get(activeIndex);
    row?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  if (!open || !anchorRect || !placement) return null;

  const trimmed = query.trim();

  return createPortal(
    <div
      ref={menuRef}
      data-tb-overlay="true"
      data-state="open"
      data-mention-menu="true"
      style={{
        left: `${placement.left}px`,
        width: `${placement.width}px`,
        top: placement.top !== undefined ? `${placement.top}px` : undefined,
        bottom: placement.bottom !== undefined ? `${placement.bottom}px` : undefined,
      }}
      className="tb-pop-anim fixed z-50 rounded-[var(--radius-lg)] border border-border bg-surface p-2 text-sm text-ink shadow-[var(--tb-shadow-pop)] outline-none dark:border-border-strong dark:bg-surface-subtle"
    >
      <div
        id={listId}
        role="listbox"
        aria-label="Mention a task"
        data-state="open"
        style={{ maxHeight: `${placement.listMaxHeight}px` }}
        className="tb-menu-scroll -mr-2 -mb-2 space-y-0.5 overflow-y-auto pb-2 [scrollbar-gutter:stable]"
      >
        {tasks.length === 0 ? (
          <p className="px-2 py-1 text-xs leading-5 text-ink-muted">No matching tasks</p>
        ) : (
          tasks.map((task, index) => {
            const stages = stagesByBoard.get(task.boardId) ?? [];
            const stageIndex = task.stageId ? stages.findIndex((s) => s.id === task.stageId) : -1;
            const stage = stageIndex >= 0 ? stages[stageIndex] : undefined;
            const done = task.status === "done";
            const otherBoard =
              currentBoardId && task.boardId !== currentBoardId ? boardNames.get(task.boardId) : undefined;
            const showBoard = !currentBoardId ? boardNames.get(task.boardId) : otherBoard;
            const isActive = index === activeIndex;

            return (
              <button
                key={task.id}
                ref={(el) => {
                  if (el) rowRefs.current.set(index, el);
                  else rowRefs.current.delete(index);
                }}
                id={`${listId}-${index}`}
                type="button"
                role="option"
                aria-selected={isActive}
                tabIndex={-1}
                data-mention-option={task.identifier}
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => onHover(index)}
                onClick={() => onPick(task)}
                className={cn(
                  "flex h-7 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-sm text-ink transition-colors duration-100 pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-2.5 pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]",
                  isActive ? "bg-surface-hover" : "hover:bg-surface-hover",
                )}
              >
                <StageIcon
                  index={Math.max(stageIndex, 0)}
                  count={stages.length}
                  color={stage?.color}
                  empty={!stage}
                  done={done}
                />
                <span className="w-20 shrink-0 truncate text-2xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                  <Highlighted text={task.identifier} query={trimmed} />
                </span>
                <span
                  className={cn("min-w-0 flex-1 truncate", done ? "text-ink-muted" : "text-ink")}
                  title={task.title ?? undefined}
                >
                  <Highlighted text={task.title?.trim() || "Untitled task"} query={trimmed} />
                </span>
                {showBoard && (
                  <span className="max-w-24 shrink-0 truncate text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                    {showBoard}
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>
    </div>,
    document.body,
  );
}
