import { Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { HelpCircle, Menu } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isApiError } from "../api/client";
import { useEventStream } from "../api/events";
import { useMe, useTask, useUsers } from "../api/hooks";
import { APP_NAME } from "../lib/appName";
import { backgroundModule, useBackgroundModule } from "../lib/backgroundModule";
import { useHotkey } from "../lib/hotkeys";
import { activeWorkspaces } from "../lib/places";
import { restoreRowFocus } from "../lib/taskFocus";
import { useIsMobile } from "../lib/useMediaQuery";
import { useOpenTask } from "../lib/useOpenTask";
import { useWorkspace, useWorkspaceParams } from "../lib/workspace";
import { tabTitle } from "../lib/workspaceLogic";
import { Button, Tooltip, useToast } from "../ui";
import { NewBoardDialog } from "./NewBoardDialog";
import { NewTaskDialog } from "./NewTaskDialog";
import { NewWorkspaceDialog } from "./NewWorkspaceDialog";
import { OfflineBanner, OfflineIndicator, useOffline } from "./OfflineIndicator";
import { SearchButton } from "./SearchButton";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { Sidebar } from "./Sidebar";
import { ArchivedWorkspacesDialog } from "./settings/workspaces/ArchivedWorkspacesDialog";
import { TaskPaneSlot } from "./TaskPaneSlot";
import { TopBarContext, type TopBarMeta } from "./TopBar";
import { KeyHints } from "./task-keys/KeyHints";
import { TaskKeys } from "./task-keys/TaskKeys";
import { ImageViewer } from "./task-pane/files/ImageViewer";
import { useDropGuard } from "./task-pane/files/paneFiles";
import { UploadNotices } from "./task-pane/files/UploadNotices";
import { UndoHotkey } from "./UndoHotkey";
import { TopBarSwitcher } from "./WorkspaceSwitcher";

const commandPalette = backgroundModule(() => import("./CommandPalette"));

const SIDEBAR_COLLAPSED_KEY = "taskboard-sidebar-collapsed";

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

/** The frame around every page of a workspace. `lost` is whether the person can no longer use it. */
export function AppShell({ lost }: { lost: boolean }) {
  const { data: me } = useMe();
  const workspace = useWorkspace();
  const params = useWorkspaceParams();
  const active = useMemo(() => activeWorkspaces(me?.workspaces), [me?.workspaces]);
  const several = active.length > 1;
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
    select: (s) => /^\/[^/]+\/boards\/([^/]+)/.exec(s.location.pathname)?.[1],
  });
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  /** Without the workspace's address: when only that changes, the page stays up with what is typed in it. */
  const page = pathname.replace(/^\/[^/]+/, "");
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
  const [newWorkspaceOpen, setNewWorkspaceOpen] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [meta, setMetaState] = useState<TopBarMeta>({ title: APP_NAME });
  const [titleContainer, setTitleContainer] = useState<HTMLDivElement | null>(null);
  const [actionsContainer, setActionsContainer] = useState<HTMLDivElement | null>(null);
  const [rowContainer, setRowContainer] = useState<HTMLDivElement | null>(null);

  const paletteOpenRef = useRef(false);
  const paletteAwaitingFocusRef = useRef(false);
  /** What had the focus before the palette opened. */
  const paletteReturnRef = useRef<HTMLElement | null>(null);
  const bufferedKeysRef = useRef("");
  /** The page the palette opens on. */
  const palettePageRef = useRef<"root" | "workspace">("root");

  const setMeta = useCallback((next: TopBarMeta) => {
    setMetaState((prev) => (prev.title === next.title && prev.tab === next.tab ? prev : next));
  }, []);

  const isAuthed = Boolean(me?.user || me?.token);
  // One shared, always-warm people list for avatars, pickers and the board filter.
  useUsers(isAuthed);
  const { data: openTaskData, error: openTaskError } = useTask(isAuthed ? taskParam : undefined);

  useEffect(() => {
    if (!isMobile) setMobileOpen(false);
  }, [isMobile]);

  useEffect(() => {
    if (wasMobileOpenRef.current && !mobileOpen) menuButtonRef.current?.focus({ preventScroll: true });
    wasMobileOpenRef.current = mobileOpen;
  }, [mobileOpen]);

  // Keep document.title synced to the current route or open task pane.
  useEffect(() => {
    const { identifier, title } = openTaskData ?? { identifier: taskParam, title: null };
    document.title = tabTitle({
      page: several ? (meta.tab ?? meta.title) : meta.title,
      task: taskParam ? [identifier, title].filter(Boolean).join(" ") : null,
      workspace: workspace.name,
      appName: APP_NAME,
      several,
    });
  }, [meta, openTaskData, taskParam, workspace.name, several]);

  useDropGuard();
  const streamStatus = useEventStream(isAuthed && !lost);
  const isOffline = useOffline(streamStatus) && isAuthed;

  const openNewBoard = useCallback(() => setNewBoardOpen(true), []);
  const openNewWorkspace = useCallback(() => setNewWorkspaceOpen(true), []);
  const openArchivedWorkspaces = useCallback(() => setArchivedOpen(true), []);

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
      palettePageRef.current = "root";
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

  useHotkey("g h", () => void navigate({ to: "/$workspaceSlug", params }), {
    description: "Go to Home",
    group: "Navigation",
    enabled: isAuthed && !paletteOpen,
  });

  useHotkey("g c", () => void navigate({ to: "/$workspaceSlug/calendar", params }), {
    description: "Go to Calendar",
    group: "Navigation",
    enabled: isAuthed && !paletteOpen,
  });

  useHotkey("g a", () => void navigate({ to: "/$workspaceSlug/activity", params }), {
    description: "Go to Activity",
    group: "Navigation",
    enabled: isAuthed && !paletteOpen,
  });

  const openSwitcher = useCallback(() => {
    palettePageRef.current = "workspace";
    openCommandPalette(true);
  }, [openCommandPalette]);

  useHotkey("g w", openSwitcher, {
    description: "Switch workspace",
    group: "Navigation",
    enabled: isAuthed && !paletteOpen && several,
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
    if (!isAuthed) return;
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
  }, [isAuthed, saveScroll]);

  // Save scroll per history entry and restore it on Back/Forward, never across ?task= updates.
  useLayoutEffect(() => {
    if (!isAuthed) return;
    const main = mainRef.current;
    const prevKey = activeKeyRef.current;
    if (prevKey) saveScroll(prevKey, lastScrollTopRef.current);

    const pathChanged = prevPathnameRef.current !== page;
    prevPathnameRef.current = page;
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
  }, [page, pathname, routeStateKey, isAuthed, saveScroll]);

  const restInert = Boolean(taskParam && isMobile);

  return (
    <TopBarContext.Provider value={topBarValue}>
      <div className="flex h-dvh w-full overflow-hidden bg-bg text-ink" inert={mobileOpen}>
        <div className="pointer-events-none fixed left-4 top-4 z-50 focus-within:pointer-events-auto">
          <button
            type="button"
            onClick={() => {
              const main = mainRef.current;
              if (!main) return;
              main.setAttribute("tabindex", "-1");
              main.focus({ preventScroll: true });
            }}
            className="group sr-only focus:not-sr-only"
          >
            <span className="inline-flex h-6 items-center rounded-[var(--radius-md)] border border-border-strong bg-surface px-2 text-xs font-medium text-ink shadow-[var(--tb-shadow-pop)] group-hover:bg-surface-hover group-active:bg-surface-active pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]">
              Skip to content
            </span>
          </button>
        </div>
        <Sidebar
          collapsed={collapsed}
          onToggleCollapse={toggleCollapsed}
          mobileOpen={mobileOpen}
          onCloseMobile={() => setMobileOpen(false)}
          onOpenNewBoard={openNewBoard}
          inert={restInert}
          workspaces={active}
          onNewWorkspace={openNewWorkspace}
          onArchivedWorkspaces={openArchivedWorkspaces}
        />

        <div className="@container/shell flex min-w-0 flex-1 flex-col overflow-hidden">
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
              {several && (
                <TopBarSwitcher
                  workspaces={active}
                  onNewWorkspace={openNewWorkspace}
                  onArchivedWorkspaces={openArchivedWorkspaces}
                />
              )}
              <div className="flex h-5 min-w-0 items-center gap-2 text-sm font-medium text-ink pointer-coarse:h-auto pointer-coarse:gap-1 pointer-coarse:text-[length:var(--tb-text-heading)]">
                <div ref={setTitleContainer} className="peer contents" />
                <span className="truncate peer-[:not(:empty)]:hidden">{meta.title}</span>
              </div>
            </div>

            {isOffline && !restInert && <OfflineIndicator />}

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

          {isOffline && !restInert && <OfflineBanner />}

          <div className="flex min-h-0 flex-1 overflow-hidden">
            <div className="relative flex min-w-0 flex-1 flex-col">
              <div ref={setRowContainer} inert={restInert} />
              <main
                ref={mainRef}
                id="main-content"
                inert={restInert}
                onBlur={(event) => {
                  if (event.target === event.currentTarget) event.currentTarget.removeAttribute("tabindex");
                }}
                className="min-h-0 flex-1 overflow-y-auto p-5 outline-none pointer-coarse:pr-[max(20px,env(safe-area-inset-right))] pointer-coarse:pb-[max(20px,env(safe-area-inset-bottom))] pointer-coarse:pl-[max(20px,env(safe-area-inset-left))]"
              >
                <div key={page} className="h-full tb-page-in">
                  <Outlet />
                </div>
              </main>
              {isAuthed && <KeyHints />}
            </div>

            {isAuthed && (
              <TaskPaneSlot
                taskIdOrKey={taskParam}
                commentId={commentParam}
                isOffline={isOffline}
                onClose={closeTask}
              />
            )}
          </div>
        </div>

        <NewBoardDialog open={newBoardOpen} onOpenChange={setNewBoardOpen} />
        <NewWorkspaceDialog open={newWorkspaceOpen} onOpenChange={setNewWorkspaceOpen} />
        <ArchivedWorkspacesDialog open={archivedOpen} onOpenChange={setArchivedOpen} />
        {isAuthed && (
          <NewTaskDialog open={newTaskOpen} onOpenChange={setNewTaskOpen} defaultBoardId={boardIdMatch} />
        )}
        {isAuthed && palette.module && (
          <palette.module.CommandPalette
            open={paletteOpen}
            onOpenChange={openCommandPalette}
            onNewTask={() => setNewTaskOpen(true)}
            onNewBoard={openNewBoard}
            firstPage={palettePageRef.current}
            onNewWorkspace={openNewWorkspace}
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
        <ImageViewer />
        {isAuthed && !lost && <UploadNotices openTask={taskParam} />}
        {isAuthed && <TaskKeys paneTask={taskParam} />}
        {isAuthed && <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />}
      </div>
    </TopBarContext.Provider>
  );
}
