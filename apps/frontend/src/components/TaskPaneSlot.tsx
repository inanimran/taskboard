import { X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, isApiError } from "../api/client";
import { useTask } from "../api/hooks";
import { useHotkey } from "../lib/hotkeys";
import { currentSurface, isInPane } from "../lib/taskFocus";
import { useIsMobile } from "../lib/useMediaQuery";
import { Button, EmptyState, Spinner } from "../ui";
import { OfflineBanner } from "./OfflineIndicator";
import { preloadMarkdown } from "./task-pane/MarkdownView";
import { preloadNotesEditor } from "./task-pane/TaskNotes";
import { TaskPaneContent } from "./task-pane/TaskPaneContent";

const WIDTH_KEY = "taskboard-pane-width";
/** Every pane used to store this as its width, whether or not anyone had chosen it. */
const OLD_DEFAULT_WIDTH = 384;
const MIN_WIDTH = 304;
const MAX_WIDTH = 720;
/** What the sidebar and the page beside the pane keep at least. */
const REST_WIDTH = 480;

const defaultWidth = (windowWidth: number) => (windowWidth >= 1440 ? 440 : 384);
const maxWidth = (windowWidth: number) => Math.min(MAX_WIDTH, Math.max(384, windowWidth - REST_WIDTH));

/** The width the user dragged the pane to, if they ever did. */
function readPaneWidth(): number | null {
  try {
    const raw = Number(localStorage.getItem(WIDTH_KEY));
    if (raw >= MIN_WIDTH && raw <= MAX_WIDTH && raw !== OLD_DEFAULT_WIDTH) return raw;
  } catch {
    // Ignore storage access errors.
  }
  return null;
}

export interface TaskPaneSlotProps {
  taskIdOrKey: string | undefined;
  commentId?: string;
  isOffline?: boolean;
  onClose: () => void;
}

export function TaskPaneSlot({ taskIdOrKey, commentId, isOffline = false, onClose }: TaskPaneSlotProps) {
  const isOpen = Boolean(taskIdOrKey);
  const [mounted, setMounted] = useState(isOpen);
  const lastKeyRef = useRef<string | undefined>(taskIdOrKey);
  if (taskIdOrKey) lastKeyRef.current = taskIdOrKey;
  const displayKey = taskIdOrKey ?? lastKeyRef.current;
  const closeTimerRef = useRef<number | undefined>(undefined);
  const active = mounted || isOpen;
  const isMobile = useIsMobile();
  const { data: task, isLoading, isPlaceholderData, error } = useTask(active ? displayKey : undefined);
  // A failed refetch keeps the task it had, and with it whatever is being typed: also when it was deleted.
  const isGone = isApiError(error) && error.status === 404;
  const [chosenWidth, setChosenWidth] = useState<number | null>(readPaneWidth);
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const widest = maxWidth(windowWidth);
  const width = Math.min(widest, chosenWidth ?? defaultWidth(windowWidth));
  const [resizing, setResizing] = useState(false);
  const draggingRef = useRef(false);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  // Ready before the first task opens, so its notes appear with the rest of the pane.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void preloadMarkdown();
      void preloadNotesEditor();
    }, 300);
    return () => window.clearTimeout(timer);
  }, []);

  // Keep the closing pane on screen for the exit animation, cancelling at once if another task opens.
  useEffect(() => {
    if (isOpen) {
      if (closeTimerRef.current !== undefined) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = undefined;
      }
      setMounted(true);
      return;
    }
    if (!mounted) return;
    if (closeTimerRef.current !== undefined) window.clearTimeout(closeTimerRef.current);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    closeTimerRef.current = window.setTimeout(
      () => {
        closeTimerRef.current = undefined;
        setMounted(false);
      },
      reduced ? 0 : 100,
    );
    return () => {
      if (closeTimerRef.current !== undefined) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = undefined;
      }
    };
  }, [isOpen, mounted]);

  // Capture trigger focus when the pane opens, and restore it when the pane closes.
  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    } else if (!isOpen && wasOpenRef.current) {
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      requestAnimationFrame(() => {
        const active = document.activeElement;
        // The keys moved on to another task while the pane was open.
        if (active && active !== document.body && !isInPane(active)) return;
        if (currentSurface()?.restoreFocus()) return;
        if (target?.isConnected && !target.closest("[inert]")) target.focus({ preventScroll: true });
      });
    }
    wasOpenRef.current = isOpen;
  }, [isOpen]);

  // Persist pane width outside of state updaters once resizing settles.
  useEffect(() => {
    if (resizing || chosenWidth === null) return;
    try {
      localStorage.setItem(WIDTH_KEY, String(chosenWidth));
    } catch {
      // Ignore storage errors.
    }
  }, [chosenWidth, resizing]);

  useHotkey("escape", onClose, {
    enabled: isOpen,
    allowInInputs: false,
    layer: "pane",
    description: "Close task pane",
    group: "Task pane",
  });

  const startResize = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    draggingRef.current = true;
    setResizing(true);
    const onMove = (moveEvent: PointerEvent) => {
      if (!draggingRef.current) return;
      const wanted = window.innerWidth - moveEvent.clientX;
      setChosenWidth(Math.min(maxWidth(window.innerWidth), Math.max(MIN_WIDTH, wanted)));
    };
    const onUp = () => {
      draggingRef.current = false;
      setResizing(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const update = () => setWindowWidth(window.innerWidth);
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [isOpen]);

  if (!active || !displayKey) return null;

  const paneClassName = [
    "fixed inset-0 z-40 flex w-full flex-col border-l border-border bg-surface pointer-coarse:border-l-0 md:relative md:inset-auto md:z-auto md:w-[var(--pane-width)] md:shrink-0 md:pointer-coarse:border-l",
    isOpen ? "tb-pane-in" : "tb-pane-out pointer-events-none",
  ].join(" ");
  const paneState = isOpen ? "open" : "closed";
  const paneStyle = { "--pane-width": `${width}px` } as React.CSSProperties;
  const paneLabel = task ? `Task ${task.identifier}` : "Task details";

  // On a phone the pane covers the page and what it says about the connection.
  const notice = isMobile && isOffline ? <OfflineBanner inPane /> : null;

  const paneChildren = (
    <>
      <div
        role="slider"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="Resize task pane"
        aria-valuemin={MIN_WIDTH}
        aria-valuemax={widest}
        aria-valuenow={width}
        onPointerDown={startResize}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") {
            e.preventDefault();
            setChosenWidth(Math.min(widest, width + 20));
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            setChosenWidth(Math.max(MIN_WIDTH, width - 20));
          }
        }}
        className="absolute inset-y-0 left-0 z-10 hidden w-1.5 -translate-x-1/2 cursor-col-resize hover:bg-accent/35 md:block"
      />

      {isLoading && !task ? (
        <>
          <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border px-4 pointer-coarse:h-[calc(var(--tb-bar-h)+env(safe-area-inset-top))] pointer-coarse:pt-[env(safe-area-inset-top)] pointer-coarse:pr-1">
            <span className="text-xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
              {displayKey}
            </span>
            <Button size="sm" variant="ghost" iconOnly aria-label="Close task pane" onClick={onClose}>
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </div>
          {notice}
          <DelayedReveal className="flex items-center gap-2 p-4 text-sm text-ink-secondary">
            <Spinner size="sm" />
            <span>Loading {displayKey}…</span>
          </DelayedReveal>
        </>
      ) : !task ? (
        <>
          <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border px-4 pointer-coarse:h-[calc(var(--tb-bar-h)+env(safe-area-inset-top))] pointer-coarse:pt-[env(safe-area-inset-top)] pointer-coarse:pr-1">
            <span className="text-xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
              {displayKey}
            </span>
            <Button size="sm" variant="ghost" iconOnly aria-label="Close task pane" onClick={onClose}>
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </div>
          {notice}
          <div className="p-4">
            <EmptyState
              title="Could not load task"
              description={errorMessage(error, "An unexpected error occurred.")}
              action={
                <Button size="sm" variant="secondary" onClick={onClose}>
                  Close pane
                </Button>
              }
            />
          </div>
        </>
      ) : (
        <TaskPaneContent
          key={task.id}
          task={task}
          commentId={commentId}
          isPlaceholderData={isPlaceholderData}
          gone={isGone}
          notice={notice}
          onClose={onClose}
        />
      )}
    </>
  );

  if (isMobile) {
    return (
      <div
        role="dialog"
        data-task-pane=""
        aria-modal="true"
        aria-label={paneLabel}
        data-state={paneState}
        style={paneStyle}
        className={paneClassName}
      >
        {paneChildren}
      </div>
    );
  }

  return (
    <aside
      data-task-pane=""
      aria-label={paneLabel}
      data-state={paneState}
      style={paneStyle}
      className={paneClassName}
    >
      {paneChildren}
    </aside>
  );
}

function DelayedReveal({ className, children }: { className: string; children: ReactNode }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 300);
    return () => window.clearTimeout(timer);
  }, []);
  return <div className={`${className} ${visible ? "tb-fade-in" : "opacity-0"}`}>{children}</div>;
}
