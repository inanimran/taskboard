import { type QueryClient, useQueries, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type {
  BoardCards,
  BoardStage,
  CalendarTask,
  HomeTaskGroups,
  Task,
  TaskListResult,
} from "@taskboard/client";
import { canManageAccount } from "@taskboard/core/browser";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  Bot,
  Calendar,
  Check,
  CheckCircle2,
  Circle,
  Columns3,
  Flag,
  FolderKanban,
  Home,
  Link2,
  Plus,
  Search,
  Settings,
  Star,
  SunMoon,
  Trash2,
  User,
  X,
} from "lucide-react";
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { errorMessage, isApiError } from "../api/client";
import {
  useArchivedBoards,
  useBoards,
  useLabels,
  useMe,
  useMultiUser,
  useSettings,
  useTask,
  useTasks,
  useUsers,
} from "../api/hooks";
import { type QuickCreateVars, useQuickCreateTask } from "../api/hooks/quickAdd";
import { IDEMPOTENCY_GONE_MESSAGE, sendIdempotent } from "../api/idempotency";
import { randomId } from "../api/ownEvents";
import { stagesQuery } from "../api/queries";
import { useCopyForAgent, warmAgentPrompt } from "../lib/agentPrompt";
import { copyText } from "../lib/clipboard";
import {
  dueDay,
  formatDue,
  parseTaskIdentifier,
  quickDueDay,
  safeTimezone,
  type TimeFormat,
  timeFormatOf,
} from "../lib/date";
import { activeWorkspaces } from "../lib/places";
import { parseQuickAdd } from "../lib/quickAdd";
import { keyOf, TASK_KEYS, type TaskAction } from "../lib/taskKeys";
import { onTaskStorageCleared, recentTasksKey } from "../lib/taskStorage";
import { useTheme } from "../lib/theme";
import { useOpenTask } from "../lib/useOpenTask";
import { useTaskActions } from "../lib/useTaskActions";
import { useScope, useWorkspace, useWorkspaceParams } from "../lib/workspace";
import { filterWorkspaces, sameNamed, sortWorkspaces } from "../lib/workspaceLogic";
import { Dialog, DialogContent, DialogDescription, DialogTitle, Kbd, useToast } from "../ui";
import { Avatar, UnassignedIcon } from "./Avatar";
import {
  labelMatchesQuery,
  matchRanges,
  rankBoards,
  rankTasks,
  themeToggleMatchesQuery,
  topBoards,
} from "./paletteRanking";
import { retryVars, useFailedAddStore } from "./quick-add/failedAdds";
import { archivedReason, listState, quickAddProblem } from "./quick-add/quickAddProblem";
import { StageIcon } from "./StageIcon";
import { WorkspaceMark } from "./WorkspaceMark";
import { WorkspaceName } from "./WorkspaceName";

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onNewTask: () => void;
  onNewBoard: () => void;
  onNewWorkspace: () => void;
  /** The page it opens on; the others are reached from the first. */
  firstPage?: "root" | "workspace";
  activeTask?: Task | null;
  consumeBufferedQuery?: () => string;
  bufferedTick?: number;
  onInputReady?: () => void;
  /** Called when it is gone and nothing else took the focus. */
  onClosed?: () => void;
}

type PalettePage = "root" | "workspace" | "task" | "priority" | "due" | "stage" | "assignee";

type PaletteTask = {
  id: string;
  identifier: string;
  title: string | null;
  boardId: string;
  stageId: string | null;
  status: Task["status"];
  priority: Task["priority"];
  dueAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  assigneeId: string | null;
  assignee: Task["assignee"];
  labels?: Task["labels"];
};

const PRIORITIES: Array<{ value: Task["priority"]; label: string; dotClass: string }> = [
  { value: "none", label: "No priority", dotClass: "border border-border-strong bg-transparent" },
  { value: "low", label: "Low", dotClass: "bg-ink-muted" },
  { value: "normal", label: "Normal", dotClass: "bg-accent" },
  { value: "high", label: "High", dotClass: "bg-danger" },
];

const HOME_GROUPS = ["overdue", "today", "upcoming", "noDate", "doneToday"] as const;
const QUICK_DUE: Record<string, "today" | "tomorrow" | "next-week"> = {
  "due:today": "today",
  "due:tomorrow": "tomorrow",
  "due:next-week": "next-week",
};
/** The key that does the same outside the palette. */
const TaskKeyHint = ({ action }: { action: TaskAction }) => <Kbd variant="plain">{keyOf(action)}</Kbd>;
const MAX_RECENTS = 5;

function isTaskLike(value: unknown): value is Task {
  return Boolean(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      "id" in value &&
      "identifier" in value &&
      typeof (value as Task).identifier === "string",
  );
}

/** Collects deduplicated task records across all TanStack Query caches for instant palette search. */
export function collectCachedTasks(qc: QueryClient): Task[] {
  const byId = new Map<string, Task>();
  const add = (task: Task) => {
    const existing = byId.get(task.id);
    if (!existing || task.updatedAt > existing.updatedAt) {
      byId.set(task.id, task);
    }
  };

  for (const { state } of qc.getQueryCache().findAll({ queryKey: ["task"] })) {
    // A task found deleted keeps its last data for as long as something shows it.
    if (isApiError(state.error) && state.error.status === 404) continue;
    const { data } = state;
    if (isTaskLike(data)) add(data);
    else if (Array.isArray(data)) {
      for (const item of data) {
        if (isTaskLike(item)) add(item);
      }
    }
  }

  for (const [key, data] of qc.getQueriesData<BoardCards>({ queryKey: ["board"] })) {
    if (key[2] !== "cards" || !data || typeof data !== "object" || !("columns" in data)) continue;
    for (const col of data.columns) {
      for (const task of col.tasks) add(task);
    }
  }

  for (const [, data] of qc.getQueriesData<HomeTaskGroups>({ queryKey: ["home"] })) {
    if (!data) continue;
    for (const group of HOME_GROUPS) {
      const list = data[group];
      if (!Array.isArray(list)) continue;
      for (const task of list) add(task as unknown as Task);
    }
  }

  for (const [, data] of qc.getQueriesData<TaskListResult>({ queryKey: ["tasks"] })) {
    if (!data?.tasks) continue;
    for (const task of data.tasks) add(task);
  }

  for (const [, data] of qc.getQueriesData<CalendarTask[]>({ queryKey: ["calendar"] })) {
    if (!Array.isArray(data)) continue;
    for (const task of data) add(task as unknown as Task);
  }

  return [...byId.values()];
}

function pickPaletteTask(task: PaletteTask): PaletteTask {
  return {
    id: task.id,
    identifier: task.identifier,
    title: task.title,
    boardId: task.boardId,
    stageId: task.stageId,
    status: task.status,
    priority: task.priority,
    dueAt: task.dueAt,
    completedAt: task.completedAt,
    updatedAt: task.updatedAt,
    assigneeId: task.assigneeId ?? null,
    assignee: task.assignee ?? null,
    labels: task.labels,
  };
}

function readRecents(scope: string): PaletteTask[] {
  try {
    const raw = localStorage.getItem(recentTasksKey(scope));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isTaskLike)
      .slice(0, MAX_RECENTS)
      .map((task) => pickPaletteTask(task as PaletteTask));
  } catch {
    return [];
  }
}

function sameTaskSnapshot(a: PaletteTask, b: PaletteTask): boolean {
  return (
    a.id === b.id &&
    a.identifier === b.identifier &&
    a.title === b.title &&
    a.status === b.status &&
    a.dueAt === b.dueAt &&
    a.completedAt === b.completedAt &&
    a.stageId === b.stageId &&
    a.assigneeId === b.assigneeId &&
    a.updatedAt === b.updatedAt
  );
}

function writeRecents(scope: string, tasks: PaletteTask[]): void {
  try {
    localStorage.setItem(recentTasksKey(scope), JSON.stringify(tasks));
  } catch {
    // Ignore storage errors.
  }
}

function formatDoneDay(iso: string | null, tz: string): string | null {
  if (!iso) return null;
  const day = dueDay(iso, tz);
  if (!day) return null;
  const date = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  const sameYear = day.slice(0, 4) === dueDay(new Date().toISOString(), tz)?.slice(0, 4);
  return new Intl.DateTimeFormat(undefined, {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(date);
}

function paletteTaskFact(task: PaletteTask, tz: string, timeFormat: TimeFormat, boardName?: string): string {
  if (task.status === "done") {
    const day = formatDoneDay(task.completedAt, tz);
    return day ? `Done ${day}` : "Done";
  }
  if (task.dueAt) return formatDue(task.dueAt, { tz, timeFormat }) ?? "";
  return boardName ?? "";
}

function PaletteItem({
  id,
  active,
  onActivate,
  onHover,
  className,
  children,
  rowRef,
}: {
  id: string;
  active: boolean;
  onActivate: (id: string) => void;
  onHover: (id: string) => void;
  className?: string;
  children: ReactNode;
  rowRef?: (el: HTMLDivElement | null) => void;
}) {
  return (
    <div
      ref={rowRef}
      id={`palette-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`}
      role="option"
      tabIndex={-1}
      aria-selected={active}
      data-palette-item={id}
      onMouseMove={() => onHover(id)}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onActivate(id)}
      onKeyDown={(event) => {
        if (event.key === "Enter") onActivate(id);
      }}
      className={`flex cursor-pointer items-center gap-2 rounded-[var(--radius-md)] px-2 text-sm text-ink transition-colors duration-100 pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-2.5 pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:[&>svg]:h-[var(--tb-icon-sm)] pointer-coarse:[&>svg]:w-[var(--tb-icon-sm)] ${
        className ?? "h-7"
      } ${active ? "bg-surface-hover" : ""}`}
    >
      {children}
    </div>
  );
}

/** For a workspace with its address below. */
const TALL_ROW = "min-h-10 py-1 pointer-coarse:h-auto! pointer-coarse:min-h-[var(--tb-row-h)]";

function GroupHeading({ children }: { children: ReactNode }) {
  return (
    <div className="px-2 pb-1 pt-2 text-xs font-medium text-ink-muted pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-secondary)]">
      {children}
    </div>
  );
}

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

export function CommandPalette({
  open,
  onOpenChange,
  onNewTask,
  onNewBoard,
  onNewWorkspace,
  firstPage = "root",
  activeTask,
  consumeBufferedQuery,
  bufferedTick,
  onInputReady,
  onClosed,
}: CommandPaletteProps) {
  const qc = useQueryClient();
  const { key: scope } = useScope();
  const boardsQuery = useBoards();
  const { data: boards = [] } = boardsQuery;
  const archivedBoards = useArchivedBoards({ enabled: open });
  const { data: settings } = useSettings();
  const tz = safeTimezone(settings?.personal.timezone);
  const timeFormat = timeFormatOf(settings?.personal.timeFormat);
  const navigate = useNavigate();
  const multiUser = useMultiUser();
  const { data: users = [] } = useUsers();
  const { data: me } = useMe();
  const activeUsers = useMemo(
    () =>
      users
        .filter((user) => !user.disabled)
        .sort(
          (a, b) =>
            Number(b.id === me?.user?.id) - Number(a.id === me?.user?.id) ||
            a.username.localeCompare(b.username),
        ),
    [users, me?.user?.id],
  );
  const { openTask, closeTask } = useOpenTask();
  const { cycleMode, mode } = useTheme();
  const { toast } = useToast();
  const actions = useTaskActions();
  const copyForAgent = useCopyForAgent();

  const createTask = useQuickCreateTask();
  const adds = useFailedAddStore();

  const current = useWorkspace();
  const params = useWorkspaceParams();
  const managesServer = canManageAccount(me?.user?.serverRole ?? null, "member");
  const workspaces = useMemo(() => sortWorkspaces(activeWorkspaces(me?.workspaces)), [me?.workspaces]);
  const several = workspaces.length > 1;
  const clashing = useMemo(() => sameNamed(workspaces), [workspaces]);

  const [page, setPage] = useState<PalettePage>(firstPage);
  const firstPageRef = useRef(firstPage);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [actionTask, setActionTask] = useState<PaletteTask | null>(null);
  const [recents, setRecents] = useState<PaletteTask[]>(() => readRecents(scope));

  const inputRef = useRef<HTMLInputElement | null>(null);
  const prevContextRef = useRef("");
  const movedRef = useRef(false);
  const boardSigRef = useRef("");
  const savedRootQueryRef = useRef("");
  const rowRefs = useRef(new Map<string, HTMLDivElement>());

  const stageQueries = useQueries({
    queries: boards.map((board) => ({ ...stagesQuery(board.id), enabled: open })),
  });
  const stagesByBoard = useMemo(() => {
    const map = new Map<string, BoardStage[]>();
    boards.forEach((board, index) => {
      const data = stageQueries[index]?.data;
      if (data) map.set(board.id, data);
    });
    return map;
  }, [boards, stageQueries]);

  const boardNameById = useMemo(() => new Map(boards.map((b) => [b.id, b.name])), [boards]);
  const defaultBoardId = useMemo(() => boards.find((b) => b.isDefault)?.id ?? boards[0]?.id, [boards]);
  const { data: defaultLabels = [] } = useLabels(defaultBoardId);

  const recordRecent = useCallback(
    (task: PaletteTask) => {
      const snapshot = pickPaletteTask(task);
      setRecents((prev) => {
        if (prev[0] && sameTaskSnapshot(prev[0], snapshot)) return prev;
        const next = [snapshot, ...prev.filter((item) => item.id !== snapshot.id)].slice(0, MAX_RECENTS);
        writeRecents(scope, next);
        return next;
      });
    },
    [scope],
  );

  // Opening a task anywhere in the app updates the recent list; the palette stays mounted.
  useEffect(() => {
    if (activeTask) recordRecent(activeTask as PaletteTask);
  }, [activeTask, recordRecent]);

  useEffect(() => onTaskStorageCleared(() => setRecents([])), []);

  useLayoutEffect(() => {
    if (!open || bufferedTick === -1) return;
    const chunk = consumeBufferedQuery?.();
    if (chunk) {
      setQuery((prev) => prev + chunk);
    }
    const input = inputRef.current;
    if (input && document.activeElement !== input) {
      input.focus();
    }
    if (input && document.activeElement === input) {
      onInputReady?.();
    }
  }, [open, bufferedTick, consumeBufferedQuery, onInputReady]);

  useLayoutEffect(() => {
    if (!open) return;
    firstPageRef.current = firstPage;
    setPage(firstPage);
  }, [open, firstPage]);

  useEffect(() => {
    if (!open) {
      setPage("root");
      setQuery("");
      setDebouncedQuery("");
      setSelected("");
      setActionTask(null);
      savedRootQueryRef.current = "";
      prevContextRef.current = "";
      return;
    }
    if (page !== "root") {
      setDebouncedQuery("");
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 180);
    return () => window.clearTimeout(timer);
  }, [open, page, query]);

  const trimmedQuery = query.trim();
  const parsedKey = useMemo(() => (page === "root" ? parseTaskIdentifier(query) : null), [page, query]);
  const keyJumpIdentifier = parsedKey ? `${parsedKey.key}-${parsedKey.number}` : null;

  const { data: jumpedTask } = useTask(open && page === "root" ? keyJumpIdentifier : null);
  const { data: searchResults } = useTasks(
    { q: debouncedQuery, status: "all", limit: 10 },
    { enabled: open && page === "root" && debouncedQuery.length > 0 },
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: recompute when server results or recents change
  const cachedTasks = useMemo(() => {
    if (!open) return [];
    return collectCachedTasks(qc);
  }, [open, qc, searchResults?.tasks, recents]);

  const cachedById = useMemo(() => new Map(cachedTasks.map((task) => [task.id, task])), [cachedTasks]);

  const recentTasks = useMemo(
    () =>
      recents
        .map((recent) => (cachedById.get(recent.id) as PaletteTask | undefined) ?? recent)
        .slice(0, MAX_RECENTS),
    [recents, cachedById],
  );

  const localMatches = useMemo(() => rankTasks(cachedTasks, trimmedQuery, 10), [cachedTasks, trimmedQuery]);

  // Preserve local matches in-place and append server-only matches so the highlighted row never jumps.
  const matchingTasks = useMemo(() => {
    if (page !== "root" || !trimmedQuery) return [];
    const seen = new Set(localMatches.map((t) => t.id));
    const serverExtra =
      debouncedQuery === trimmedQuery && searchResults?.tasks
        ? searchResults.tasks.filter((t) => !seen.has(t.id))
        : [];
    return [...localMatches, ...serverExtra].slice(0, 15);
  }, [page, trimmedQuery, debouncedQuery, localMatches, searchResults?.tasks]);

  const matchedBoards = useMemo(() => {
    if (page !== "root" || !trimmedQuery) return [];
    return rankBoards(boards, trimmedQuery);
  }, [page, trimmedQuery, boards]);

  const matchedWorkspaces = useMemo(() => {
    if (page !== "root" || !trimmedQuery || !several) return [];
    return filterWorkspaces(workspaces, trimmedQuery).filter((workspace) => workspace.id !== current.id);
  }, [page, trimmedQuery, several, workspaces, current.id]);

  const topMatchedBoards = useMemo(() => {
    if (page !== "root" || !trimmedQuery) return [];
    return topBoards(boards, trimmedQuery);
  }, [page, trimmedQuery, boards]);

  const lowerMatchedBoards = useMemo(() => {
    const topIds = new Set(topMatchedBoards.map((board) => board.id));
    return matchedBoards.filter((board) => !topIds.has(board.id));
  }, [matchedBoards, topMatchedBoards]);

  const createParsed = useMemo(() => {
    if (page !== "root" || !trimmedQuery) return null;
    return parseQuickAdd(trimmedQuery, {
      tz,
      boards,
      archivedBoards,
      labels: defaultLabels,
      defaultBoardId,
      users: multiUser ? activeUsers.map(({ id, username }) => ({ id, username })) : [],
      multiUser,
      currentUserId: me?.user?.id,
    });
  }, [
    page,
    trimmedQuery,
    tz,
    boards,
    archivedBoards,
    defaultLabels,
    defaultBoardId,
    multiUser,
    activeUsers,
    me?.user?.id,
  ]);

  const canAddFromQuery = Boolean(trimmedQuery && createParsed?.title);

  const parsedCustomDue = useMemo(() => {
    if (page !== "due" || !trimmedQuery) return null;
    const parsed = parseQuickAdd(trimmedQuery, { tz, boards, labels: [], dates: true });
    return parsed.due ?? null;
  }, [page, trimmedQuery, tz, boards]);

  const taskRegistry = useMemo(() => {
    const map = new Map<string, PaletteTask>();
    const add = (task: PaletteTask | null | undefined) => {
      if (task) map.set(task.id, task);
    };
    for (const task of matchingTasks) add(task as PaletteTask);
    for (const task of recentTasks) add(task);
    if (jumpedTask) add(jumpedTask as PaletteTask);
    add(actionTask);
    return map;
  }, [matchingTasks, recentTasks, jumpedTask, actionTask]);

  const run = useCallback(
    (fn: () => void) => {
      onOpenChange(false);
      fn();
    },
    [onOpenChange],
  );

  const openTaskPane = useCallback(
    (identifier: string) => {
      const task = [...taskRegistry.values()].find(
        (item) => item.identifier.toLowerCase() === identifier.toLowerCase(),
      );
      if (task) recordRecent(task);
      run(() => openTask(identifier));
    },
    [taskRegistry, recordRecent, run, openTask],
  );

  const openActionsForTask = useCallback(
    (task: PaletteTask) => {
      savedRootQueryRef.current = query;
      setActionTask(task);
      warmAgentPrompt(qc, task.id);
      void qc.prefetchQuery(stagesQuery(task.boardId));
      setPage("task");
      setQuery("");
      setDebouncedQuery("");
      setSelected("");
      inputRef.current?.focus();
    },
    [qc, query],
  );

  const back = useCallback(() => {
    if (page === "root" || page === firstPageRef.current) return;
    if (page === "task" || page === "workspace") {
      setActionTask(null);
      setPage("root");
      setQuery(savedRootQueryRef.current);
      setDebouncedQuery("");
      setSelected("");
    } else {
      setPage("task");
      setQuery("");
      setDebouncedQuery("");
      setSelected("");
    }
    inputRef.current?.focus();
  }, [page]);

  const enterSubPage = (next: PalettePage) => {
    setPage(next);
    setQuery("");
    setDebouncedQuery("");
    setSelected("");
    inputRef.current?.focus();
  };

  const handleCopyLink = (task: PaletteTask) => {
    const url = new URL(window.location.href);
    url.searchParams.set("task", task.identifier);
    run(() => {
      void copyText(url.toString()).then(
        () => toast({ title: "Link copied", variant: "success" }),
        (err) =>
          toast({
            title: "Copy failed",
            description: errorMessage(
              err,
              err instanceof Error ? err.message : "Could not copy link to clipboard.",
            ),
            variant: "danger",
          }),
      );
    });
  };

  const handleCreateFromQuery = () => {
    if (!createParsed?.title) return;
    const board =
      boards.find((item) => item.id === (createParsed.boardId ?? defaultBoardId)) ??
      boards.find((item) => item.isDefault) ??
      boards[0];
    const { archivedBoard } = createParsed;
    if (!board || archivedBoard) {
      toast({
        title: `Could not add “${createParsed.title}”`,
        description: archivedBoard
          ? archivedReason(archivedBoard.name)
          : quickAddProblem({ list: listState(boardsQuery) }),
        variant: "danger",
      });
      return;
    }
    const input = {
      title: createParsed.title,
      boardId: board.id,
      ...(createParsed.due ? { dueAt: createParsed.due } : {}),
      ...(createParsed.priority ? { priority: createParsed.priority } : {}),
      ...(createParsed.recurrence ? { recurrence: createParsed.recurrence } : {}),
      ...(createParsed.labelIds.length ? { labelIds: createParsed.labelIds } : {}),
      ...(createParsed.assigneeId ? { assigneeId: createParsed.assigneeId } : {}),
    };
    const labels = defaultLabels.filter((label) => input.labelIds?.includes(label.id));
    const rawQuery = trimmedQuery;
    const vars = { input, board, labels, tz, idempotencyKey: randomId() };
    run(() => {
      const send = (sourceId: string | null = null, sendVars: QuickCreateVars = vars) => {
        if (sourceId && !adds.beginSend(sourceId)) return;
        const finish = () => {
          if (sourceId) adds.endSend(sourceId);
        };
        let currentVars: QuickCreateVars = {
          ...sendVars,
          idempotencyKey: sendVars.idempotencyKey ?? randomId(),
        };
        // Kept from the moment it leaves the palette, for when the page closes before the answer.
        const keptId = sourceId ?? adds.startSending({ place: "palette", text: rawQuery, vars: currentVars });
        void sendIdempotent(
          currentVars.idempotencyKey ?? randomId(),
          (nextKey) => {
            currentVars = { ...currentVars, idempotencyKey: nextKey };
            adds.setKey(keptId, nextKey);
          },
          (idempotencyKey) => createTask.mutateAsync({ ...currentVars, idempotencyKey }),
        ).then((result) => {
          finish();
          if (result.ok) {
            const created = result.value;
            adds.resolve(keptId, rawQuery);
            recordRecent(created as PaletteTask);
            toast({
              title: `Created ${created.identifier}`,
              description: created.title ?? rawQuery,
              action: { label: "Open", onClick: () => openTask(created.identifier) },
            });
            return;
          }
          const message = result.gone
            ? IDEMPOTENCY_GONE_MESSAGE
            : errorMessage(result.error, "Failed to create task.");
          const add = adds.keep({ place: "palette", text: rawQuery, message, vars: currentVars }, keptId);
          toast({
            title: `Could not add “${rawQuery}”`,
            description: message,
            variant: "danger",
            ...(result.gone
              ? {}
              : {
                  group: {
                    key: "failed:add:palette",
                    title: (count: number) => `Could not add ${count} tasks`,
                  },
                }),
            action: { label: "Retry", onClick: () => send(add.id, retryVars(add)) },
          });
        });
      };
      send();
    });
  };

  const stageInfoOf = (task: PaletteTask) => {
    const stages = stagesByBoard.get(task.boardId) ?? [];
    const index = task.stageId ? stages.findIndex((stage) => stage.id === task.stageId) : -1;
    if (index < 0) return { index: 0, count: stages.length, color: null as string | null, empty: true };
    const stage = stages[index];
    return { index, count: stages.length, color: stage?.color ?? null, empty: false };
  };

  const taskRowBody = (task: PaletteTask) => {
    const info = stageInfoOf(task);
    const done = task.status === "done";
    const fact = paletteTaskFact(task, tz, timeFormat, boardNameById.get(task.boardId));
    return (
      <>
        <StageIcon index={info.index} count={info.count} color={info.color} empty={info.empty} done={done} />
        <span
          className={`min-w-0 flex-1 truncate text-sm font-medium ${
            done ? "text-ink-muted line-through decoration-ink-muted/60" : "text-ink"
          }`}
        >
          <Highlighted text={task.title ?? "Untitled task"} query={trimmedQuery} />
        </span>
        <span className="shrink-0 text-2xs text-ink-muted tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]">
          <Highlighted text={task.identifier} query={trimmedQuery} />
        </span>
        {fact && (
          <span className="shrink-0 max-sm:hidden text-xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
            {fact}
          </span>
        )}
      </>
    );
  };

  const rootGroups: Array<{ title: string; ids: string[] }> = [];
  const pageRows: Array<{
    id: string;
    label: string;
    icon: ReactNode;
    hint?: ReactNode;
    /** Shown instead of the label. */
    body?: ReactNode;
    className?: string;
    /** A line above sets it off from the rows before. */
    isApart?: boolean;
  }> = [];

  if (page === "root") {
    if (!trimmedQuery) {
      if (recentTasks.length > 0) {
        rootGroups.push({ title: "Recent", ids: recentTasks.map((task) => `task:${task.id}`) });
      }
      rootGroups.push({
        title: "Actions",
        ids: [
          "action:new-task",
          "action:new-board",
          ...(several ? ["action:switch-workspace"] : []),
          "action:theme",
        ],
      });
    } else {
      if (keyJumpIdentifier) rootGroups.push({ title: "Direct jump", ids: [`jump:${keyJumpIdentifier}`] });
      if (topMatchedBoards.length > 0) {
        rootGroups.push({
          title: "Boards",
          ids: topMatchedBoards.map((board) => `board:${board.id}`),
        });
      }
      if (matchingTasks.length > 0) {
        rootGroups.push({ title: "Tasks", ids: matchingTasks.map((task) => `task:${task.id}`) });
      }
      if (lowerMatchedBoards.length > 0) {
        rootGroups.push({
          title: topMatchedBoards.length > 0 ? "More boards" : "Boards",
          ids: lowerMatchedBoards.map((board) => `board:${board.id}`),
        });
      }
      if (matchedWorkspaces.length > 0) {
        rootGroups.push({
          title: "Workspaces",
          ids: matchedWorkspaces.map((workspace) => `workspace:${workspace.id}`),
        });
      }
      const matchingActions: string[] = [];
      if (labelMatchesQuery("New task", trimmedQuery)) matchingActions.push("action:new-task");
      if (labelMatchesQuery("New board", trimmedQuery)) matchingActions.push("action:new-board");
      if (several && labelMatchesQuery("Switch workspace", trimmedQuery)) {
        matchingActions.push("action:switch-workspace");
      }
      if (managesServer && labelMatchesQuery("New workspace", trimmedQuery)) {
        matchingActions.push("action:new-workspace");
      }
      if (themeToggleMatchesQuery(trimmedQuery)) matchingActions.push("action:theme");
      if (matchingActions.length > 0) rootGroups.push({ title: "Actions", ids: matchingActions });
      const goToEntries: Array<{ id: string; label: string }> = [
        { id: "goto:home", label: "Go to Home" },
        { id: "goto:calendar", label: "Go to Calendar" },
        { id: "goto:activity", label: "Go to Activity" },
        { id: "goto:trash", label: "Go to Trash" },
        { id: "goto:settings", label: "Go to Settings" },
        ...(managesServer
          ? [
              { id: "goto:server-accounts", label: "Go to Server accounts" },
              { id: "goto:server-workspaces", label: "Go to Server workspaces" },
            ]
          : []),
      ];
      const matchingGoTo = goToEntries.filter((entry) => labelMatchesQuery(entry.label, trimmedQuery));
      if (matchingGoTo.length > 0) {
        rootGroups.push({ title: "Go to", ids: matchingGoTo.map((entry) => entry.id) });
      }
      if (canAddFromQuery) rootGroups.push({ title: "", ids: [`add:${trimmedQuery}`] });
    }
  } else if (page === "workspace") {
    for (const workspace of filterWorkspaces(workspaces, trimmedQuery)) {
      pageRows.push({
        id: `workspace:${workspace.id}`,
        label: workspace.name,
        body: <WorkspaceName workspace={workspace} isClashing={clashing.has(workspace.id)} />,
        className: clashing.has(workspace.id) ? TALL_ROW : undefined,
        icon: <WorkspaceMark workspace={workspace} size="xs" />,
        hint: workspace.id === current.id && (
          <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-label="On screen now" />
        ),
      });
    }
    if (managesServer && (!trimmedQuery || labelMatchesQuery("New workspace", trimmedQuery))) {
      pageRows.push({
        id: "action:new-workspace",
        label: "New workspace",
        isApart: pageRows.length > 0,
        icon: <Plus className="h-3.5 w-3.5 shrink-0 text-ink-secondary" aria-hidden="true" />,
      });
    }
  } else if (page === "task" && actionTask) {
    pageRows.push(
      {
        id: "tact:complete",
        label: actionTask.status === "done" ? "Reopen task" : "Complete task",
        icon:
          actionTask.status === "done" ? (
            <Circle className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden="true" />
          ),
        hint: <TaskKeyHint action="complete" />,
      },
      {
        id: "tact:due",
        label: TASK_KEYS.date.label,
        icon: <Calendar className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />,
        hint: <TaskKeyHint action="date" />,
      },
      {
        id: "tact:stage",
        label: TASK_KEYS.stage.label,
        icon: <Columns3 className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />,
        hint: <TaskKeyHint action="stage" />,
      },
      {
        id: "tact:priority",
        label: TASK_KEYS.priority.label,
        icon: <Flag className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />,
        hint: <TaskKeyHint action="priority" />,
      },
      ...(multiUser
        ? [
            {
              id: "tact:assignToMe",
              label:
                actionTask.assigneeId && actionTask.assigneeId === me?.user?.id
                  ? "Unassign me"
                  : "Assign to me",
              icon: <User className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />,
              hint: <TaskKeyHint action="assignToMe" />,
            },
            {
              id: "tact:assignee",
              label: "Set assignee",
              icon: <User className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />,
              hint: <TaskKeyHint action="assignee" />,
            },
          ]
        : []),
      {
        id: "tact:copy",
        label: "Copy link",
        icon: <Link2 className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />,
      },
      {
        id: "tact:agent",
        label: TASK_KEYS.copyForAgent.label,
        icon: <Bot className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />,
        hint: <TaskKeyHint action="copyForAgent" />,
      },
      {
        id: "tact:delete",
        label: TASK_KEYS.delete.label,
        icon: <Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden="true" />,
        hint: <TaskKeyHint action="delete" />,
      },
    );
  } else if (page === "priority" && actionTask) {
    for (const option of PRIORITIES) {
      pageRows.push({
        id: `priority:${option.value}`,
        label: option.label,
        icon: <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${option.dotClass}`} />,
        hint:
          actionTask.priority === option.value ? (
            <Check className="ml-auto h-3.5 w-3.5 text-accent" aria-hidden="true" />
          ) : undefined,
      });
    }
  } else if (page === "due" && actionTask) {
    if (parsedCustomDue) {
      pageRows.push({
        id: "due:custom",
        label: `Set due to ${formatDue(parsedCustomDue, { tz, timeFormat }) ?? parsedCustomDue}`,
        icon: <Calendar className="h-3.5 w-3.5 text-accent" aria-hidden="true" />,
      });
    }
    pageRows.push(
      {
        id: "due:today",
        label: "Today",
        icon: <Calendar className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />,
        hint: <TaskKeyHint action="today" />,
      },
      {
        id: "due:tomorrow",
        label: "Tomorrow",
        icon: <Calendar className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />,
        hint: <TaskKeyHint action="tomorrow" />,
      },
      {
        id: "due:next-week",
        label: "Next week",
        icon: <Calendar className="h-3.5 w-3.5 text-ink-secondary" aria-hidden="true" />,
        hint: <TaskKeyHint action="nextWeek" />,
      },
    );
    if (actionTask.dueAt) {
      pageRows.push({
        id: "due:clear",
        label: "Clear due date",
        icon: <Calendar className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />,
      });
    }
  } else if (page === "stage" && actionTask) {
    const stages = stagesByBoard.get(actionTask.boardId) ?? [];
    stages.forEach((stage, index) => {
      pageRows.push({
        id: `stage:${stage.id}`,
        label: stage.name,
        icon: <StageIcon index={index} count={stages.length} color={stage.color} />,
        hint:
          actionTask.stageId === stage.id ? (
            <Check className="ml-auto h-3.5 w-3.5 text-accent" aria-hidden="true" />
          ) : undefined,
      });
    });
  } else if (page === "assignee" && actionTask && multiUser) {
    const meId = me?.user?.id;
    const currentUser = users.find((user) => user.id === meId);
    const currentDisabled =
      actionTask.assignee?.disabled && actionTask.assignee.id !== meId
        ? (users.find((user) => user.id === actionTask.assignee?.id) ?? actionTask.assignee)
        : null;
    if (currentUser) {
      pageRows.push({
        id: `assignee:${currentUser.id}`,
        label: `${currentUser.username} (you)`,
        icon: <Avatar user={{ id: currentUser.id, username: currentUser.username }} size="sm" />,
        hint:
          actionTask.assigneeId === currentUser.id ? (
            <Check className="ml-auto h-3.5 w-3.5 text-accent" aria-hidden="true" />
          ) : undefined,
      });
    }
    pageRows.push({
      id: "assignee:unassigned",
      label: "Unassigned",
      icon: <UnassignedIcon size="sm" />,
      hint:
        actionTask.assigneeId === null ? (
          <Check className="ml-auto h-3.5 w-3.5 text-accent" aria-hidden="true" />
        ) : undefined,
    });
    if (currentDisabled) {
      pageRows.push({
        id: `assignee:${currentDisabled.id}`,
        label: `${currentDisabled.username} (turned off)`,
        icon: (
          <Avatar
            user={{ id: currentDisabled.id, username: currentDisabled.username, disabled: true }}
            size="sm"
          />
        ),
        hint:
          actionTask.assigneeId === currentDisabled.id ? (
            <Check className="ml-auto h-3.5 w-3.5 text-accent" aria-hidden="true" />
          ) : undefined,
      });
    }
    for (const user of activeUsers) {
      if (user.id === meId) continue;
      pageRows.push({
        id: `assignee:${user.id}`,
        label: user.username,
        icon: <Avatar user={{ id: user.id, username: user.username }} size="sm" />,
        hint:
          actionTask.assigneeId === user.id ? (
            <Check className="ml-auto h-3.5 w-3.5 text-accent" aria-hidden="true" />
          ) : undefined,
      });
    }
  }

  const filteredPageRows = pageRows.filter(
    (row) =>
      (page !== "task" && page !== "assignee") || !trimmedQuery || labelMatchesQuery(row.label, trimmedQuery),
  );

  const flatIds =
    page === "root" ? rootGroups.flatMap((group) => group.ids) : filteredPageRows.map((row) => row.id);
  const activeId = flatIds.includes(selected) ? selected : (flatIds[0] ?? "");

  // Only update the default highlight when the query or sub-page changes, or a matching board
  // arrives before the user has moved the selection.
  useEffect(() => {
    if (!open) return;
    const contextKey = `${page}:${actionTask?.id ?? ""}:${trimmedQuery}`;
    const boardSig = `${topMatchedBoards.map((board) => board.id).join(",")}|${lowerMatchedBoards.map((board) => board.id).join(",")}`;
    const contextChanged = contextKey !== prevContextRef.current;
    const boardsChanged = boardSig !== boardSigRef.current;
    if (!contextChanged && (movedRef.current || !boardsChanged)) return;
    prevContextRef.current = contextKey;
    boardSigRef.current = boardSig;
    if (contextChanged) movedRef.current = false;

    if (page === "root") {
      if (!trimmedQuery) {
        setSelected(recentTasks[0] ? `task:${recentTasks[0].id}` : "action:new-task");
      } else if (keyJumpIdentifier) {
        setSelected(`jump:${keyJumpIdentifier}`);
      } else if (topMatchedBoards[0]) {
        setSelected(`board:${topMatchedBoards[0].id}`);
      } else if (matchingTasks[0]) {
        setSelected(`task:${matchingTasks[0].id}`);
      } else if (lowerMatchedBoards[0]) {
        setSelected(`board:${lowerMatchedBoards[0].id}`);
      } else if (matchedWorkspaces[0]) {
        setSelected(`workspace:${matchedWorkspaces[0].id}`);
      } else if (canAddFromQuery) {
        setSelected(`add:${trimmedQuery}`);
      } else {
        setSelected("");
      }
    } else {
      setSelected("");
    }
  }, [
    open,
    page,
    actionTask?.id,
    trimmedQuery,
    recentTasks,
    keyJumpIdentifier,
    matchingTasks,
    topMatchedBoards,
    lowerMatchedBoards,
    matchedWorkspaces,
    canAddFromQuery,
  ]);

  // Keep the active row visible without moving the palette itself.
  useEffect(() => {
    if (!open || !activeId) return;
    rowRefs.current.get(activeId)?.scrollIntoView({ block: "nearest" });
  }, [open, activeId]);

  const selectByUser = (id: string) => {
    movedRef.current = true;
    setSelected(id);
  };

  const activate = (id: string) => {
    if (id.startsWith("task:")) {
      const task = taskRegistry.get(id.slice(5));
      if (task) openTaskPane(task.identifier);
      return;
    }
    if (id.startsWith("jump:")) {
      openTaskPane(jumpedTask?.identifier ?? id.slice(5));
      return;
    }
    if (id.startsWith("workspace:")) {
      const workspace = workspaces.find((item) => item.id === id.slice(10));
      if (!workspace) return;
      const isHere = workspace.id === current.id;
      run(() => {
        if (isHere) return;
        void navigate({ to: "/$workspaceSlug", params: { workspaceSlug: workspace.slug }, search: {} });
      });
      return;
    }
    if (id.startsWith("board:")) {
      const boardId = id.slice(6);
      run(() => void navigate({ to: "/$workspaceSlug/boards/$boardId", params: { ...params, boardId } }));
      return;
    }
    if (id.startsWith("add:")) {
      handleCreateFromQuery();
      return;
    }
    if (id === "action:new-task") {
      run(onNewTask);
      return;
    }
    if (id === "action:new-board") {
      run(onNewBoard);
      return;
    }
    if (id === "action:switch-workspace") {
      savedRootQueryRef.current = query;
      enterSubPage("workspace");
      return;
    }
    if (id === "action:new-workspace") {
      run(onNewWorkspace);
      return;
    }
    if (id === "action:theme") {
      run(cycleMode);
      return;
    }
    if (id === "goto:home") {
      run(() => void navigate({ to: "/$workspaceSlug", params }));
      return;
    }
    if (id === "goto:calendar") {
      run(() => void navigate({ to: "/$workspaceSlug/calendar", params }));
      return;
    }
    if (id === "goto:activity") {
      run(() => void navigate({ to: "/$workspaceSlug/activity", params }));
      return;
    }
    if (id === "goto:trash") {
      run(() => void navigate({ to: "/$workspaceSlug/trash", params }));
      return;
    }
    if (id === "goto:settings") {
      run(() => void navigate({ to: "/$workspaceSlug/settings", params }));
      return;
    }
    if (id === "goto:server-accounts") {
      run(() => void navigate({ to: "/$workspaceSlug/settings/server/accounts", params }));
      return;
    }
    if (id === "goto:server-workspaces") {
      run(() => void navigate({ to: "/$workspaceSlug/settings/server/workspaces", params }));
      return;
    }
    if (page === "task" && actionTask) {
      if (id === "tact:complete") {
        const task = actionTask;
        run(() => actions.toggleDone(task, task.status !== "done"));
      } else if (id === "tact:delete") {
        const task = actionTask;
        run(() => {
          actions.remove(task);
          if (activeTask?.id === task.id) closeTask();
        });
      } else if (id === "tact:due") {
        enterSubPage("due");
      } else if (id === "tact:stage") {
        const task = actionTask;
        void qc.ensureQueryData(stagesQuery(task.boardId)).then(
          () => enterSubPage("stage"),
          () => enterSubPage("stage"),
        );
      } else if (id === "tact:priority") {
        enterSubPage("priority");
      } else if (id === "tact:assignToMe") {
        const task = actionTask;
        run(() => actions.assignToMe(task));
      } else if (id === "tact:assignee") {
        enterSubPage("assignee");
      } else if (id === "tact:copy") {
        handleCopyLink(actionTask);
      } else if (id === "tact:agent") {
        const { id: taskId } = actionTask;
        run(() => copyForAgent(taskId, { warmed: true }));
      }
      return;
    }
    if (page === "priority" && actionTask && id.startsWith("priority:")) {
      const option = PRIORITIES.find((item) => item.value === id.slice(9));
      const task = actionTask;
      if (option) run(() => actions.setPriority(task, option.value, option.label));
      return;
    }
    if (page === "due" && actionTask) {
      const task = actionTask;
      const day = QUICK_DUE[id];
      if (day) run(() => actions.moveToDay(task, quickDueDay(day, new Date(), tz)));
      else if (id === "due:custom" && parsedCustomDue) run(() => actions.setDue(task, parsedCustomDue));
      else if (id === "due:clear") run(() => actions.clearDay(task));
      return;
    }
    if (page === "stage" && actionTask && id.startsWith("stage:")) {
      const stageId = id.slice(6);
      const stage = stagesByBoard.get(actionTask.boardId)?.find((item) => item.id === stageId);
      const task = actionTask;
      run(() => actions.setStage(task, stageId, stage?.name ?? "another stage"));
    }
    if (page === "assignee" && actionTask && id.startsWith("assignee:")) {
      const value = id.slice("assignee:".length);
      const task = actionTask;
      if (value === "unassigned") run(() => actions.setAssignee(task, null));
      else {
        const user =
          activeUsers.find((item) => item.id === value) ??
          users.find((item) => item.id === value) ??
          (actionTask.assignee?.id === value ? actionTask.assignee : null);
        if (user) run(() => actions.setAssignee(task, user.id, { id: user.id, username: user.username }));
      }
    }
  };

  const placeholderByPage: Record<PalettePage, string> = {
    root: "Search tasks, KEY-12, or commands…",
    workspace: "Switch workspace…",
    task: "Filter actions…",
    priority: "Set priority…",
    due: "Set due date (e.g. tomorrow, fri)…",
    stage: "Move to stage…",
    assignee: "Assign to…",
  };

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const index = flatIds.indexOf(activeId);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (flatIds.length === 0) return;
      const next = flatIds[Math.min(flatIds.length - 1, index < 0 ? 0 : index + 1)];
      if (next) selectByUser(next);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (flatIds.length === 0) return;
      const next = flatIds[Math.max(0, index < 0 ? 0 : index - 1)];
      if (next) selectByUser(next);
      return;
    }
    if (event.key === "Enter") {
      if (event.shiftKey && page === "root" && canAddFromQuery) {
        event.preventDefault();
        handleCreateFromQuery();
        return;
      }
      if (activeId) {
        event.preventDefault();
        activate(activeId);
      }
      return;
    }
    if (event.key === "ArrowRight" || (event.key === "Tab" && !event.shiftKey)) {
      if (page === "root" && (activeId.startsWith("task:") || activeId.startsWith("jump:"))) {
        const task = activeId.startsWith("task:")
          ? taskRegistry.get(activeId.slice(5))
          : ((jumpedTask as PaletteTask | undefined) ??
            matchingTasks.find((item) => item.identifier.toLowerCase() === keyJumpIdentifier?.toLowerCase()));
        if (task) {
          event.preventDefault();
          openActionsForTask(task);
        }
      }
      return;
    }
    if (event.key === "ArrowLeft") {
      if (page !== "root") {
        event.preventDefault();
        back();
      }
      return;
    }
    if (event.key === "Backspace" && page !== "root" && query === "") {
      event.preventDefault();
      back();
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showClose={false}
        scrollable={false}
        bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden"
        onEscapeKeyDown={(event) => {
          if (page !== "root" && page !== "workspace") {
            event.preventDefault();
            back();
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (document.activeElement === document.body) onClosed?.();
        }}
        className="top-[15vh]! max-w-[640px]! translate-y-0! p-0! pointer-coarse:top-[8vh]!"
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <DialogDescription className="sr-only">
          Search tasks by text or KEY-N, switch boards, and run actions
        </DialogDescription>
        <div className="flex min-h-0 flex-1 flex-col text-ink">
          <div className="flex h-9 items-center gap-2 border-b border-border px-3 pointer-coarse:h-[var(--tb-bar-h)] pointer-coarse:px-2">
            {page !== "root" && page !== firstPageRef.current ? (
              <button
                type="button"
                aria-label="Back"
                onClick={back}
                className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-ink-muted hover:bg-surface-hover hover:text-ink pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:w-[var(--tb-control-h)]"
              >
                <ArrowLeft
                  className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
                  aria-hidden="true"
                />
              </button>
            ) : (
              <Search
                className="h-4 w-4 shrink-0 text-ink-muted pointer-coarse:ml-1 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
                aria-hidden="true"
              />
            )}
            {page !== "root" && actionTask && (
              <span className="max-w-40 shrink-0 truncate text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                {actionTask.title ?? actionTask.identifier} /
              </span>
            )}
            <input
              ref={inputRef}
              data-tb-palette-input="true"
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onFocus={() => onInputReady?.()}
              onKeyDown={onInputKeyDown}
              placeholder={placeholderByPage[page]}
              aria-label="Command palette search"
              role="combobox"
              aria-expanded="true"
              aria-controls="command-palette-list"
              aria-activedescendant={
                activeId ? `palette-${activeId.replace(/[^a-zA-Z0-9_-]/g, "-")}` : undefined
              }
              className="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-ink-muted focus:outline-none pointer-coarse:h-full pointer-coarse:text-[length:var(--tb-text-input)]"
            />
            <Kbd variant="plain" className="pointer-coarse:hidden">
              Esc
            </Kbd>
            <button
              type="button"
              aria-label="Close"
              onClick={() => onOpenChange(false)}
              className="hidden h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] text-ink-muted hover:bg-surface-hover hover:text-ink pointer-coarse:inline-flex pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:w-[var(--tb-control-h)]"
            >
              <X
                className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
                aria-hidden="true"
              />
            </button>
          </div>

          <div
            id="command-palette-list"
            role="listbox"
            aria-label="Command palette results"
            className="tb-menu-scroll min-h-0 flex-1 max-h-[min(round(down,62vh,32px),448px)] scroll-py-1 overflow-y-auto p-1 pointer-coarse:max-h-[min(round(down,62vh,44px),440px)]"
          >
            {flatIds.length === 0 && (
              <div className="py-8 text-center text-sm text-ink-muted">
                {page === "task"
                  ? "No matching actions."
                  : page === "workspace"
                    ? `No workspaces match “${trimmedQuery}”.`
                    : page === "assignee"
                      ? "No matching people."
                      : "No matching tasks, boards, or commands."}
              </div>
            )}

            {page === "root" &&
              rootGroups.map((group) => (
                // biome-ignore lint/a11y/useSemanticElements: a group of listbox options, not a form fieldset
                <div key={group.title || "Add"} role="group" aria-label={group.title || "Results"}>
                  {group.title && <GroupHeading>{group.title}</GroupHeading>}
                  {group.ids.map((id) => {
                    const active = id === activeId;
                    const setRef = (el: HTMLDivElement | null) => {
                      if (el) rowRefs.current.set(id, el);
                      else rowRefs.current.delete(id);
                    };
                    if (id.startsWith("task:")) {
                      const task = taskRegistry.get(id.slice(5));
                      if (!task) return null;
                      return (
                        <PaletteItem
                          key={id}
                          id={id}
                          active={active}
                          onActivate={activate}
                          onHover={selectByUser}
                          rowRef={setRef}
                          className="h-8"
                        >
                          {taskRowBody(task)}
                        </PaletteItem>
                      );
                    }
                    if (id.startsWith("jump:")) {
                      return (
                        <PaletteItem
                          key={id}
                          id={id}
                          active={active}
                          onActivate={activate}
                          onHover={selectByUser}
                          rowRef={setRef}
                          className="h-8"
                        >
                          <ArrowRight className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                          <span className="shrink-0 text-xs font-medium text-accent tabular-nums">
                            {jumpedTask?.identifier ?? keyJumpIdentifier}
                          </span>
                          <span className="min-w-0 flex-1 truncate">
                            {jumpedTask ? (jumpedTask.title ?? "Untitled task") : "Open task"}
                          </span>
                        </PaletteItem>
                      );
                    }
                    if (id.startsWith("board:")) {
                      const board = boards.find((item) => `board:${item.id}` === id);
                      if (!board) return null;
                      return (
                        <PaletteItem
                          key={id}
                          id={id}
                          active={active}
                          onActivate={activate}
                          onHover={selectByUser}
                          rowRef={setRef}
                        >
                          <FolderKanban
                            className="h-3.5 w-3.5 shrink-0 text-ink-secondary"
                            aria-hidden="true"
                          />
                          <span className="min-w-0 flex-1 truncate">
                            <Highlighted text={board.name} query={trimmedQuery} />
                          </span>
                          {board.starred && (
                            <Star className="h-3.5 w-3.5 shrink-0 fill-star text-star" aria-hidden="true" />
                          )}
                          <span className="ml-auto shrink-0 font-mono text-2xs text-ink-muted">
                            <Highlighted text={board.key} query={trimmedQuery} />
                          </span>
                        </PaletteItem>
                      );
                    }
                    if (id.startsWith("workspace:")) {
                      const workspace = workspaces.find((item) => `workspace:${item.id}` === id);
                      if (!workspace) return null;
                      return (
                        <PaletteItem
                          key={id}
                          id={id}
                          active={active}
                          onActivate={activate}
                          onHover={selectByUser}
                          rowRef={setRef}
                          className={clashing.has(workspace.id) ? TALL_ROW : undefined}
                        >
                          <WorkspaceMark workspace={workspace} size="xs" />
                          <WorkspaceName workspace={workspace} isClashing={clashing.has(workspace.id)}>
                            <Highlighted text={workspace.name} query={trimmedQuery} />
                          </WorkspaceName>
                          <span className="ml-auto shrink-0 text-xs text-ink-muted">Switch</span>
                        </PaletteItem>
                      );
                    }
                    if (id === "action:switch-workspace" || id === "action:new-workspace") {
                      const isSwitch = id === "action:switch-workspace";
                      return (
                        <PaletteItem
                          key={id}
                          id={id}
                          active={active}
                          onActivate={activate}
                          onHover={selectByUser}
                          rowRef={setRef}
                        >
                          {isSwitch ? (
                            <ArrowRightLeft
                              className="h-3.5 w-3.5 shrink-0 text-ink-secondary"
                              aria-hidden="true"
                            />
                          ) : (
                            <Plus className="h-3.5 w-3.5 shrink-0 text-ink-secondary" aria-hidden="true" />
                          )}
                          <span>{isSwitch ? "Switch workspace" : "New workspace"}</span>
                          {isSwitch && (
                            <span className="ml-auto flex items-center gap-1 text-2xs text-ink-muted pointer-coarse:hidden">
                              <Kbd variant="plain">G</Kbd> then <Kbd variant="plain">W</Kbd>
                            </span>
                          )}
                        </PaletteItem>
                      );
                    }
                    if (id.startsWith("add:")) {
                      return (
                        <PaletteItem
                          key={id}
                          id={id}
                          active={active}
                          onActivate={activate}
                          onHover={selectByUser}
                          rowRef={setRef}
                        >
                          <Plus className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                          <span className="min-w-0 flex-1 truncate">
                            Add <span className="font-medium">“{trimmedQuery}”</span>
                          </span>
                          <Kbd variant="plain">shift+enter</Kbd>
                        </PaletteItem>
                      );
                    }
                    if (id === "action:new-task") {
                      return (
                        <PaletteItem
                          key={id}
                          id={id}
                          active={active}
                          onActivate={activate}
                          onHover={selectByUser}
                          rowRef={setRef}
                        >
                          <Plus className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                          <span>New task</span>
                          <Kbd variant="plain" className="ml-auto pointer-coarse:hidden">
                            N
                          </Kbd>
                        </PaletteItem>
                      );
                    }
                    if (id === "action:new-board") {
                      return (
                        <PaletteItem
                          key={id}
                          id={id}
                          active={active}
                          onActivate={activate}
                          onHover={selectByUser}
                          rowRef={setRef}
                        >
                          <FolderKanban
                            className="h-3.5 w-3.5 shrink-0 text-ink-secondary"
                            aria-hidden="true"
                          />
                          <span>New board</span>
                        </PaletteItem>
                      );
                    }
                    if (id === "action:theme") {
                      return (
                        <PaletteItem
                          key={id}
                          id={id}
                          active={active}
                          onActivate={activate}
                          onHover={selectByUser}
                          rowRef={setRef}
                        >
                          <SunMoon className="h-3.5 w-3.5 shrink-0 text-ink-secondary" aria-hidden="true" />
                          <span>Toggle theme</span>
                          <span className="ml-auto text-xs capitalize text-ink-muted">{mode}</span>
                        </PaletteItem>
                      );
                    }
                    const goTo = {
                      "goto:home": { label: "Go to Home", icon: Home },
                      "goto:calendar": { label: "Go to Calendar", icon: Calendar },
                      "goto:activity": { label: "Go to Activity", icon: Activity },
                      "goto:trash": { label: "Go to Trash", icon: Trash2 },
                      "goto:settings": { label: "Go to Settings", icon: Settings },
                      "goto:server-accounts": { label: "Go to Server accounts", icon: Settings },
                      "goto:server-workspaces": { label: "Go to Server workspaces", icon: Settings },
                    }[id];
                    if (!goTo) return null;
                    const Icon = goTo.icon;
                    return (
                      <PaletteItem
                        key={id}
                        id={id}
                        active={active}
                        onActivate={activate}
                        onHover={selectByUser}
                        rowRef={setRef}
                      >
                        <Icon className="h-3.5 w-3.5 shrink-0 text-ink-secondary" aria-hidden="true" />
                        <span>{goTo.label}</span>
                      </PaletteItem>
                    );
                  })}
                </div>
              ))}

            {page !== "root" && filteredPageRows.length > 0 && (
              // biome-ignore lint/a11y/useSemanticElements: a group of listbox options, not a form fieldset
              <div role="group" aria-label={page === "workspace" ? "Switch workspace" : "Actions"}>
                {page === "workspace" && <GroupHeading>Switch workspace</GroupHeading>}
                {filteredPageRows.map((row) => (
                  <Fragment key={row.id}>
                    {row.isApart && <div aria-hidden="true" className="my-1 border-t border-border" />}
                    <PaletteItem
                      id={row.id}
                      active={row.id === activeId}
                      onActivate={activate}
                      onHover={selectByUser}
                      className={row.className}
                      rowRef={(el) => {
                        if (el) rowRefs.current.set(row.id, el);
                        else rowRefs.current.delete(row.id);
                      }}
                    >
                      {row.icon}
                      {row.body ?? <span className="min-w-0 flex-1 truncate">{row.label}</span>}
                      {row.hint}
                    </PaletteItem>
                  </Fragment>
                ))}
              </div>
            )}
          </div>
          <div className="flex h-8 items-center gap-4 border-t border-border px-3 text-2xs text-ink-muted pointer-coarse:hidden">
            <span>
              <Kbd variant="plain" className="mr-0.5 text-ink-secondary!">
                arrowup+arrowdown
              </Kbd>{" "}
              {page === "workspace" ? "Move" : "move"}
            </span>
            <span>
              <Kbd variant="plain" className="mr-0.5 text-ink-secondary!">
                enter
              </Kbd>{" "}
              {page === "workspace" ? "Switch" : "open"}
            </span>
            {page === firstPageRef.current && page !== "root" ? null : page === "root" ? (
              <span>
                <Kbd variant="plain" className="mr-0.5 text-ink-secondary!">
                  arrowright
                </Kbd>{" "}
                actions
              </span>
            ) : (
              <span>
                <Kbd variant="plain" className="mr-0.5 text-ink-secondary!">
                  arrowleft
                </Kbd>{" "}
                {page === "workspace" ? "Back" : "back"}
              </span>
            )}
            {page === "workspace" && (
              <span className="ml-auto flex items-center gap-1">
                Shortcut: <Kbd>G</Kbd> then <Kbd>W</Kbd>
              </span>
            )}
            {canAddFromQuery && page === "root" && (
              <span>
                <Kbd variant="plain" className="mr-0.5 text-ink-secondary!">
                  shift+enter
                </Kbd>{" "}
                add task
              </span>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
