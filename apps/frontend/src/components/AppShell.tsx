import { Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { HelpCircle, Menu } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { keptAccountKey } from "../api/accountKey";
import { isApiError } from "../api/client";
import { useEventStream } from "../api/events";
import { useMe, useTask, useUsers } from "../api/hooks";
import { classifySession } from "../api/sessionState";
import { APP_NAME } from "../lib/appName";
import { backgroundModule, useBackgroundModule } from "../lib/backgroundModule";
import { useHotkey } from "../lib/hotkeys";
import { restoreRowFocus } from "../lib/taskFocus";
import { useIsMobile } from "../lib/useMediaQuery";
import { useOpenTask } from "../lib/useOpenTask";
import { Button, Spinner, Tooltip, useToast } from "../ui";
import { NewBoardDialog } from "./NewBoardDialog";
import { NewTaskDialog } from "./NewTaskDialog";
import { OfflineIndicator } from "./OfflineIndicator";
import { SearchButton } from "./SearchButton";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { Sidebar } from "./Sidebar";
import { ServerAway } from "./states/ServerAway";
import { TaskPaneSlot } from "./TaskPaneSlot";
import { KeyHints } from "./task-keys/KeyHints";
import { TaskKeys } from "./task-keys/TaskKeys";
import { UndoHotkey } from "./UndoHotkey";

const commandPalette = backgroundModule(() => import("./CommandPalette"));

const SIDEBAR_COLLAPSED_KEY = "taskboard-sidebar-collapsed";

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

type TopBarMeta = {
  title: string;
};

type TopBarContextValue = {
  setMeta: (meta: TopBarMeta) => void;
  titleContainer: HTMLDivElement | null;
  actionsContainer: HTMLDivElement | null;
  rowContainer: HTMLDivElement | null;
};

const TopBarContext = createContext<TopBarContextValue | null>(null);

export function useTopBar(title: string) {
  const ctx = useContext(TopBarContext);
  useEffect(() => {
    ctx?.setMeta({ title });
  }, [ctx, title]);
}

/** Replaces the plain title in the top bar, for a page that has its heading there. */
export function TopBarTitle({ children }: { children: ReactNode }) {
  const ctx = useContext(TopBarContext);
  if (!ctx?.titleContainer) return null;
  return createPortal(children, ctx.titleContainer);
}

/** A row between the top bar and the page that stays put while the page scrolls. */
export function TopBarRow({ children }: { children: ReactNode }) {
  const ctx = useContext(TopBarContext);
  if (!ctx?.rowContainer) return null;
  return createPortal(children, ctx.rowContainer);
}

export function TopBarActions({ children }: { children: ReactNode }) {
  const ctx = useContext(TopBarContext);
  if (!ctx?.actionsContainer) return null;
  return createPortal(children, ctx.actionsContainer);
}

export function AppShell() {
  const { data: me } = useMe();
  const accountKey = useRef<string | null>(null);
  accountKey.current = keptAccountKey(accountKey.current, me);
  // A different account gets a fresh tree; the same person after an expired session keeps theirs.
  return <AppShellBody key={accountKey.current ?? "signed-out"} />;
}

function AppShellBody() {
  const { data: me, error: meError, isLoading, refetch: refetchMe } = useMe();
  const navigate = useNavigate();
  const { closeTask } = useOpenTask();
  const isMobile = useIsMobile();
  const { toast } = useToast();

  const taskParam = useRouterState({
    select: (s) => (s.location.search as { task?: string }).task,
  });
  const commentParam = useRouterState({
    select: (s) => (s.location.search as { comment?: string }).comment,
  });
  const boardIdMatch = useRouterState({
    select: (s) => {
      const match = /^\/boards\/([^/]+)/.exec(s.location.pathname);
      return match?.[1];
    },
  });
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const routeStateKey = useRouterState({
    select: (s) => (s.location.state as { __TSR_key?: string } | undefined)?.__TSR_key,
  });

  const mainRef = useRef<HTMLElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const wasMobileOpenRef = useRef(false);
  const scrollMapRef = useRef<Map<string, number>>(new Map());
  const activeKeyRef = useRef<string | null>(null);
  const prevPathnameRef = useRef<string | null>(null);
  const lastScrollTopRef = useRef(0);
  const scrollRafRef = useRef<number | null>(null);
  const seenKeysRef = useRef<Set<string>>(new Set());
  const keyAliasRef = useRef<Map<string, string>>(new Map());

  const [collapsed, setCollapsed] = useState<boolean>(readCollapsed);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [bufferedTick, setBufferedTick] = useState(0);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [newBoardOpen, setNewBoardOpen] = useState(false);
  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [meta, setMetaState] = useState<TopBarMeta>({ title: APP_NAME });
  const [titleContainer, setTitleContainer] = useState<HTMLDivElement | null>(null);
  const [actionsContainer, setActionsContainer] = useState<HTMLDivElement | null>(null);
  const [rowContainer, setRowContainer] = useState<HTMLDivElement | null>(null);
  const [retryingSession, setRetryingSession] = useState(false);

  const paletteOpenRef = useRef(false);
  const paletteAwaitingFocusRef = useRef(false);
  /** What had the focus before the palette opened. */
  const paletteReturnRef = useRef<HTMLElement | null>(null);
  const bufferedKeysRef = useRef("");

  const setMeta = useCallback((next: TopBarMeta) => {
    setMetaState((prev) => (prev.title === next.title ? prev : next));
  }, []);

  const session = classifySession(me, meError);
  const isAuthed = session === "authenticated";
  const unavailable = session === "unreachable";
  // One shared, always-warm people list for avatars, pickers and the board filter.
  useUsers(isAuthed);
  const { data: openTaskData, error: openTaskError } = useTask(isAuthed ? taskParam : undefined);

  useEffect(() => {
    // Only a real 401 (or signing out here) goes to login; a missing server stays in the app frame.
    if (session === "signed-out" || session === "unauthorized") {
      void navigate({ to: "/login", replace: true });
    }
  }, [session, navigate]);

  useEffect(() => {
    if (!isMobile) setMobileOpen(false);
  }, [isMobile]);

  useEffect(() => {
    if (wasMobileOpenRef.current && !mobileOpen) menuButtonRef.current?.focus({ preventScroll: true });
    wasMobileOpenRef.current = mobileOpen;
  }, [mobileOpen]);

  const retrySession = useCallback(() => {
    setRetryingSession(true);
    void refetchMe().finally(() => setRetryingSession(false));
  }, [refetchMe]);

  useEffect(() => {
    if (!unavailable) setRetryingSession(false);
  }, [unavailable]);

  // Keep document.title synced to the current route or open task pane.
  useEffect(() => {
    if (unavailable) {
      document.title = APP_NAME;
    } else if (taskParam && openTaskData) {
      document.title = openTaskData.title
        ? `${openTaskData.identifier} ${openTaskData.title}`
        : openTaskData.identifier;
    } else if (taskParam) {
      document.title = taskParam;
    } else {
      document.title = `${meta.title} · ${APP_NAME}`;
    }
  }, [meta.title, openTaskData, taskParam, unavailable]);

  const streamStatus = useEventStream(isAuthed);

  const openNewBoard = useCallback(() => {
    if (!unavailable) setNewBoardOpen(true);
  }, [unavailable]);

  const openCommandPalette = useCallback((open: boolean) => {
    paletteOpenRef.current = open;
    if (open) {
      paletteReturnRef.current = document.activeElement as HTMLElement | null;
      document.body.dataset.tbPaletteOpen = "1";
      paletteAwaitingFocusRef.current = true;
      bufferedKeysRef.current = "";
    } else {
      delete document.body.dataset.tbPaletteOpen;
      paletteAwaitingFocusRef.current = false;
      bufferedKeysRef.current = "";
    }
    setPaletteOpen(open);
  }, []);

  const palette = useBackgroundModule(commandPalette, paletteOpen);

  // Preload the palette chunk once idle after authentication, then mount it closed so opening
  // never waits for the module to load.
  useEffect(() => {
    if (!isAuthed) return;
    const preload = () => {
      void commandPalette.preload();
    };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(preload);
      return () => {
        window.cancelIdleCallback(id);
      };
    }
    const timer = window.setTimeout(preload, 1000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [isAuthed]);

  // Opening always tries again, even if an earlier background preload failed.
  useEffect(() => {
    if (!paletteOpen) return;
    let cancelled = false;
    void commandPalette.preload().then((isLoaded) => {
      if (isLoaded || cancelled) return;
      openCommandPalette(false);
      toast({
        title: "Search could not load",
        description: "Check your connection and try again.",
        variant: "danger",
        action: { label: "Reload", onClick: () => window.location.reload() },
      });
    });
    return () => {
      cancelled = true;
    };
  }, [paletteOpen, openCommandPalette, toast]);

  // Capture keys typed right after Ctrl+K before the palette input mounts and receives focus.
  useEffect(() => {
    const onCaptureKeyDown = (event: KeyboardEvent) => {
      if (!paletteOpenRef.current || !paletteAwaitingFocusRef.current) return;
      if (event.isComposing) return;

      const active = document.activeElement;
      if (active instanceof HTMLElement && active.dataset.tbPaletteInput === "true") {
        paletteAwaitingFocusRef.current = false;
        return;
      }

      if (event.key === "Escape" && !document.querySelector('[role="dialog"][data-state="open"]')) {
        event.preventDefault();
        event.stopPropagation();
        openCommandPalette(false);
        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        return;
      }

      if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        if (event.key.length === 1) {
          event.preventDefault();
          event.stopPropagation();
          bufferedKeysRef.current += event.key;
          setBufferedTick((t) => t + 1);
        } else if (event.key === "Backspace") {
          event.preventDefault();
          event.stopPropagation();
          bufferedKeysRef.current = bufferedKeysRef.current.slice(0, -1);
          setBufferedTick((t) => t + 1);
        }
      }
    };
    window.addEventListener("keydown", onCaptureKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", onCaptureKeyDown, { capture: true });
      delete document.body.dataset.tbPaletteOpen;
    };
  }, [openCommandPalette]);

  const consumeBufferedQuery = useCallback(() => {
    const value = bufferedKeysRef.current;
    bufferedKeysRef.current = "";
    return value;
  }, []);

  const handlePaletteInputReady = useCallback(() => {
    paletteAwaitingFocusRef.current = false;
  }, []);

  useHotkey(
    "mod+k",
    () => {
      openCommandPalette(!paletteOpenRef.current);
    },
    {
      allowInInputs: true,
      allowInOverlay: paletteOpen,
      description: "Open command palette",
      group: "Global",
      enabled: isAuthed,
    },
  );

  useHotkey("n", () => setNewTaskOpen(true), {
    description: "New task",
    group: "Global",
    enabled: isAuthed && !paletteOpen,
  });

  useHotkey("mod+n", () => setNewTaskOpen(true), {
    enabled: isAuthed && !paletteOpen,
  });

  useHotkey("?", () => setShortcutsOpen((open) => !open), {
    description: "Show keyboard shortcuts",
    group: "Global",
    enabled: isAuthed && !paletteOpen,
  });

  useHotkey("g h", () => void navigate({ to: "/" }), {
    description: "Go to Home",
    group: "Navigation",
    enabled: isAuthed && !paletteOpen,
  });

  useHotkey("g c", () => void navigate({ to: "/calendar" }), {
    description: "Go to Calendar",
    group: "Navigation",
    enabled: isAuthed && !paletteOpen,
  });

  useHotkey("g a", () => void navigate({ to: "/activity" }), {
    description: "Go to Activity",
    group: "Navigation",
    enabled: isAuthed && !paletteOpen,
  });

  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage errors.
      }
      return next;
    });
  }, []);

  const topBarValue = useMemo(
    () => ({ setMeta, titleContainer, actionsContainer, rowContainer }),
    [setMeta, titleContainer, actionsContainer, rowContainer],
  );

  const saveScroll = useCallback((key: string, top: number) => {
    const map = scrollMapRef.current;
    map.delete(key);
    map.set(key, top);
    if (map.size > 50) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  }, []);

  useEffect(() => {
    if (isLoading || !isAuthed) return;
    const main = mainRef.current;
    if (!main) return;
    const onScroll = () => {
      lastScrollTopRef.current = main.scrollTop;
      if (scrollRafRef.current != null) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const key = activeKeyRef.current;
        if (!key) return;
        saveScroll(key, main.scrollTop);
      });
    };
    main.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      main.removeEventListener("scroll", onScroll);
      if (scrollRafRef.current != null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [isAuthed, isLoading, saveScroll]);

  // Save scroll per history entry and restore it on Back/Forward, never across ?task= updates.
  useLayoutEffect(() => {
    if (isLoading || !isAuthed) return;
    const main = mainRef.current;
    const prevKey = activeKeyRef.current;
    if (prevKey) saveScroll(prevKey, lastScrollTopRef.current);

    const pathChanged = prevPathnameRef.current !== pathname;
    prevPathnameRef.current = pathname;
    const rawKey = routeStateKey ?? pathname;
    const aliasedKey = keyAliasRef.current.get(rawKey) ?? rawKey;
    const nextKey = prevKey && !pathChanged ? prevKey : aliasedKey;
    if (prevKey && !pathChanged && rawKey !== nextKey) {
      const aliases = keyAliasRef.current;
      aliases.set(rawKey, nextKey);
      if (aliases.size > 50) {
        const oldest = aliases.keys().next().value;
        if (oldest !== undefined) aliases.delete(oldest);
      }
    }
    activeKeyRef.current = nextKey;
    const isReturn = pathChanged && seenKeysRef.current.has(nextKey);
    seenKeysRef.current.add(nextKey);

    if (!pathChanged) return;
    if (!main) return;
    const restore = isReturn ? (scrollMapRef.current.get(nextKey) ?? 0) : 0;
    main.scrollTop = restore;
    lastScrollTopRef.current = restore;
  }, [pathname, routeStateKey, isAuthed, isLoading, saveScroll]);

  if (!isAuthed && !unavailable) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-bg">
        <Spinner size="lg" label="Checking session" />
      </div>
    );
  }

  const restInert = Boolean(taskParam && isMobile);

  return (
    <TopBarContext.Provider value={topBarValue}>
      <div className="flex h-dvh w-full overflow-hidden bg-bg text-ink" inert={mobileOpen}>
        <Sidebar
          collapsed={collapsed}
          onToggleCollapse={toggleCollapsed}
          mobileOpen={mobileOpen}
          onCloseMobile={() => setMobileOpen(false)}
          onOpenNewBoard={openNewBoard}
          inert={restInert}
          offline={unavailable}
        />

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <header
            inert={restInert}
            className="@container/bar flex h-11 shrink-0 items-center justify-between gap-1 bg-rail px-3 shadow-[inset_0_-1px_0_0_var(--tb-border)] @min-[480px]/bar:gap-3 md:px-4 pointer-coarse:h-[calc(var(--tb-bar-h)+env(safe-area-inset-top))] pointer-coarse:gap-0 pointer-coarse:pt-[env(safe-area-inset-top)] pointer-coarse:pr-[env(safe-area-inset-right)] pointer-coarse:pl-[env(safe-area-inset-left)]"
          >
            <div className="flex min-w-0 flex-1 items-center gap-1 @min-[480px]/bar:gap-2 pointer-coarse:gap-0">
              <Button
                ref={menuButtonRef}
                size="sm"
                variant="ghost"
                iconOnly
                aria-label="Open navigation menu"
                aria-haspopup="dialog"
                aria-expanded={mobileOpen}
                onClick={() => setMobileOpen(true)}
                className="md:hidden"
              >
                <Menu className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              <div className="flex h-5 min-w-0 items-center gap-2 text-sm font-medium text-ink pointer-coarse:h-auto pointer-coarse:gap-1 pointer-coarse:text-[length:var(--tb-text-heading)]">
                <div ref={setTitleContainer} className="peer contents" />
                <span className="truncate peer-[:not(:empty)]:hidden">{meta.title}</span>
              </div>
            </div>

            {isAuthed && <OfflineIndicator streamStatus={streamStatus} />}

            {isAuthed && (
              <div className="flex shrink-0 items-center gap-1 @min-[480px]/bar:gap-2 pointer-coarse:gap-0">
                <div
                  ref={setActionsContainer}
                  className="flex items-center gap-1 @min-[480px]/bar:gap-2 pointer-coarse:gap-0"
                />
                <SearchButton
                  onOpen={() => openCommandPalette(true)}
                  onPreload={() => void commandPalette.preload()}
                />
                <span className="hidden @min-[480px]/bar:inline-flex">
                  <Tooltip content="Keyboard shortcuts" shortcut="?">
                    <Button
                      size="md"
                      variant="ghost"
                      iconOnly
                      aria-label="Keyboard shortcuts"
                      onClick={() => setShortcutsOpen(true)}
                    >
                      <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </Tooltip>
                </span>
              </div>
            )}
          </header>

          <div className="flex min-h-0 flex-1 overflow-hidden">
            <div className="relative flex min-w-0 flex-1 flex-col">
              <div ref={setRowContainer} inert={restInert} />
              <main
                ref={mainRef}
                inert={restInert}
                className="min-h-0 flex-1 overflow-y-auto p-5 pointer-coarse:pr-[max(20px,env(safe-area-inset-right))] pointer-coarse:pb-[max(20px,env(safe-area-inset-bottom))] pointer-coarse:pl-[max(20px,env(safe-area-inset-left))]"
              >
                {unavailable ? (
                  <ServerAway onRetry={retrySession} retrying={retryingSession} />
                ) : (
                  <div key={pathname} className="h-full tb-page-in">
                    <Outlet />
                  </div>
                )}
              </main>
              {isAuthed && <KeyHints />}
            </div>

            {isAuthed && (
              <TaskPaneSlot taskIdOrKey={taskParam} commentId={commentParam} onClose={closeTask} />
            )}
          </div>
        </div>

        {(isAuthed || unavailable) && <NewBoardDialog open={newBoardOpen} onOpenChange={setNewBoardOpen} />}
        {isAuthed && (
          <NewTaskDialog open={newTaskOpen} onOpenChange={setNewTaskOpen} defaultBoardId={boardIdMatch} />
        )}
        {isAuthed && palette.module && (
          <palette.module.CommandPalette
            open={paletteOpen}
            onOpenChange={openCommandPalette}
            onNewTask={() => setNewTaskOpen(true)}
            onNewBoard={openNewBoard}
            canCreateBoard={!unavailable}
            activeTask={
              isApiError(openTaskError) && openTaskError.status === 404 ? null : (openTaskData ?? null)
            }
            consumeBufferedQuery={consumeBufferedQuery}
            bufferedTick={bufferedTick}
            onInputReady={handlePaletteInputReady}
            onClosed={() => {
              const before = paletteReturnRef.current;
              const isThere = before?.isConnected && before !== document.body && !before.closest("[inert]");
              if (isThere) before.focus({ preventScroll: true });
              else restoreRowFocus();
            }}
          />
        )}
        {isAuthed && paletteOpen && !palette.module && (
          <div data-tb-overlay="true" data-state="open" aria-hidden="true" className="hidden" />
        )}
        {isAuthed && <UndoHotkey />}
        {isAuthed && <TaskKeys paneTask={taskParam} />}
        {isAuthed && <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />}
      </div>
    </TopBarContext.Provider>
  );
}
