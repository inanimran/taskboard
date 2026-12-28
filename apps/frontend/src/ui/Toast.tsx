import { X } from "lucide-react";
import {
  type CSSProperties,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { errorMessage, onAccountChange, onSignOut } from "../api/client";
import { cn } from "../lib/cn";
import { Button } from "./Button";
import { Kbd } from "./Kbd";
import {
  addToast,
  addUndo,
  createUndoQueue,
  dropToast,
  forgetUndo,
  forgetUndoToast,
  pruneUndo,
  replaceUndo,
  restoredMessage,
  restoreUndo,
  runUndo,
  type ToastEntry,
  takeUndo,
  toastView,
  type UndoEntry,
  type UndoResult,
  type UndoStep,
} from "./toastStack";

export type ToastVariant = "default" | "success" | "danger";

export type ToastAction = {
  label: string;
  onClick: () => UndoResult;
};

export type ToastInput = {
  title: ReactNode;
  description?: string;
  variant?: ToastVariant;
  /** With the label "Undo", Ctrl+Z does the same while the toast is up. */
  action?: ToastAction;
  /** A quieter second action, left of the main one. */
  secondaryAction?: ToastAction;
  /** Milliseconds before auto-dismiss; 0 keeps the toast open until dismissed. */
  duration?: number;
  /** To dismiss it from elsewhere; a second toast with the same id replaces the first. */
  id?: string;
  /** Similar toasts in a row become one: `title` words it for all, and the action runs each one's. */
  group?: {
    key: string;
    title: (count: number) => ReactNode;
    /** What Ctrl+Z says after the grouped toast is gone. */
    undoTitle?: (count: number) => string;
  };
  /** What came back, for the toast Ctrl+Z shows when this one is gone. */
  undoMessage?: string;
};

type ToastContextValue = {
  toast: (input: ToastInput) => string;
  dismiss: (id: string) => void;
  /** Runs the newest undo. Returns false when the history is empty. */
  undoNewest: () => boolean;
  /** Adds an undo without a toast. A key replaces an earlier step of the same edit. */
  recordUndo: (entry: { key?: string; run: () => UndoResult; restored: string }) => string;
  /** Forgets an undo with this key. */
  forgetUndo: (key: string) => void;
};

const ToastContext = createContext<ToastContextValue | null>(null);

const variantBorder: Record<ToastVariant, string> = {
  default: "border-border-strong",
  success: "border-success/45",
  danger: "border-danger/45",
};

const EXIT_MS = 100;
const DEFAULT_MS = 5000;
const UNDO_FAILED = "undo-failed";

/** Keeps the focus where it is: the button goes away with its toast. */
const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();

function ToastCard({
  entry,
  onClose,
  onAction,
}: {
  entry: ToastEntry;
  onClose: (key: string) => void;
  onAction: (key: string, action: ToastAction) => void;
}) {
  const [paused, setPaused] = useState(false);
  const { title, description, variant = "default", action, secondaryAction, duration } = toastView(entry);
  const { key, exiting } = entry;
  const count = entry.members.length;
  const newest = entry.members.at(-1)?.id;
  const time = duration ?? DEFAULT_MS;

  // Each toast that joins starts the time again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: count and newest say that one joined
  useEffect(() => {
    if (exiting || time <= 0 || paused) return;
    const timer = window.setTimeout(() => onClose(key), time);
    return () => window.clearTimeout(timer);
  }, [time, exiting, key, onClose, paused, count, newest]);

  const run = (chosen: ToastAction) => {
    onAction(key, chosen);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only pauses the timer while it is being read
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={cn(
        "pointer-events-auto flex max-w-full items-center gap-2 rounded-[var(--radius-lg)] border bg-surface py-1.5 pr-1.5 pl-3 text-ink shadow-[var(--tb-shadow-pop)] dark:bg-surface-subtle",
        exiting ? "tb-toast-out" : "tb-toast-in",
        variantBorder[variant],
      )}
    >
      <div role={variant === "danger" ? "alert" : "status"} className="mr-2 min-w-0 flex-1 py-0.5">
        <div className="line-clamp-2 break-words text-sm pointer-coarse:text-[length:var(--tb-text-body)]">
          {title}
        </div>
        {description && (
          <div className="line-clamp-3 text-xs text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)]">
            {description}
          </div>
        )}
      </div>
      {secondaryAction && (
        <Button size="sm" variant="ghost" onMouseDown={keepFocus} onClick={() => run(secondaryAction)}>
          {secondaryAction.label}
        </Button>
      )}
      {action && (
        <Button
          size="sm"
          variant="ghost"
          onMouseDown={keepFocus}
          onClick={() => run(action)}
          className="text-ink"
        >
          {action.label}
          {action.label === "Undo" && (
            <span aria-hidden="true" className="flex gap-1 pointer-coarse:hidden">
              <Kbd variant="plain">mod+z</Kbd>
            </span>
          )}
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        aria-label="Dismiss notification"
        onMouseDown={keepFocus}
        onClick={() => onClose(key)}
        className="text-ink-muted"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </Button>
    </div>
  );
}

type ToastPlacement = { right: number | null; bottom: number | null };

/** While the task pane is open, keep the toast clear of it: left of it on desktop, above the comment field on phones. */
function measureToastPlacement(): ToastPlacement | null {
  const pane = document.querySelector<HTMLElement>("[data-task-pane]");
  if (pane?.dataset.state !== "open" || !pane) return null;
  if (window.matchMedia("(max-width: 767px)").matches) {
    const form = pane.querySelector<HTMLElement>('form[aria-label="New comment"]');
    if (!form) return null;
    const rect = form.getBoundingClientRect();
    return { right: null, bottom: Math.max(16, Math.round(window.innerHeight - rect.top + 8)) };
  }
  const width =
    Number.parseFloat(getComputedStyle(pane).getPropertyValue("--pane-width")) || pane.offsetWidth;
  return { right: Math.round(width + 16), bottom: null };
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [stack, setStack] = useState<ToastEntry[]>([]);
  const [placement, setPlacement] = useState<ToastPlacement | null>(null);
  const [movingPlacement, setMovingPlacement] = useState(false);
  // Read by Ctrl+Z, which can come right after the toast.
  const stackRef = useRef(stack);
  const historyRef = useRef<ReturnType<typeof addUndo>>([]);
  const [queue] = useState(createUndoQueue);
  const seqRef = useRef(0);
  const actionSeqRef = useRef(0);
  const undoSeqRef = useRef(0);
  const sessionRef = useRef(0);

  const update = useCallback((next: ToastEntry[]) => {
    stackRef.current = next;
    setStack(next);
  }, []);

  const show = useCallback(
    (input: ToastInput) => {
      seqRef.current += 1;
      const id = input.id ?? `toast-${seqRef.current}`;
      const action = input.action;
      const wrapped =
        action?.label === "Undo"
          ? {
              ...action,
              onClick: () => {
                historyRef.current = forgetUndoToast(historyRef.current, id);
                return action.onClick();
              },
            }
          : action;
      const next = addToast(stackRef.current, { ...input, id, ...(wrapped ? { action: wrapped } : {}) });
      update(next);
      if (action?.label === "Undo") {
        const toastKey = next.at(-1)?.key ?? id;
        const step: UndoStep = {
          run: action.onClick,
          restored:
            input.undoMessage ?? (typeof input.title === "string" ? `Undone: ${input.title}` : "Undone"),
          toastId: id,
          ...(input.group?.undoTitle ? { groupRestored: input.group.undoTitle } : {}),
        };
        actionSeqRef.current += 1;
        historyRef.current = addUndo(
          historyRef.current,
          `toast:${toastKey}`,
          step,
          Date.now(),
          actionSeqRef.current,
          toastKey,
        );
      }
      return id;
    },
    [update],
  );

  const runEntry = useCallback(
    async (entry: UndoEntry, wasUp: boolean): Promise<"failed" | boolean> => {
      const session = sessionRef.current;
      try {
        const result = await runUndo(entry);
        if (session !== sessionRef.current) return false;
        if (result === "failed") {
          historyRef.current = restoreUndo(historyRef.current, entry, Date.now());
          show({ id: UNDO_FAILED, title: "Could not undo", variant: "danger" });
          return "failed";
        }
        // An earlier try may still wait to be read; it worked now.
        if (result) update(dropToast(stackRef.current, UNDO_FAILED));
        if (result && !wasUp) show({ title: restoredMessage(entry) });
        return result;
      } catch (error: unknown) {
        if (session !== sessionRef.current) return false;
        historyRef.current = restoreUndo(historyRef.current, entry, Date.now());
        show({
          id: UNDO_FAILED,
          title: "Could not undo",
          description: errorMessage(error),
          variant: "danger",
        });
        return "failed";
      }
    },
    [show, update],
  );

  useEffect(() => {
    const clearToasts = () => {
      sessionRef.current += 1;
      actionSeqRef.current = 0;
      historyRef.current = [];
      queue.reset();
      update([]);
    };
    const stopSignOut = onSignOut(clearToasts);
    const stopAccountChange = onAccountChange(clearToasts);
    return () => {
      stopSignOut();
      stopAccountChange();
    };
  }, [queue, update]);

  const shown = stack.at(-1);
  const exitingKey = shown?.exiting ? shown.key : undefined;
  useEffect(() => {
    if (!exitingKey) return;
    const timer = window.setTimeout(
      () => update(stackRef.current.filter((entry) => entry.key !== exitingKey)),
      EXIT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [exitingKey, update]);

  const close = useCallback(
    (key: string) =>
      update(stackRef.current.map((entry) => (entry.key === key ? { ...entry, exiting: true } : entry))),
    [update],
  );

  const dismissEntry = useCallback(
    (key: string) => {
      const top = stackRef.current.at(-1);
      if (top?.key === key) close(key);
      else update(stackRef.current.filter((entry) => entry.key !== key));
    },
    [close, update],
  );

  const runToastAction = useCallback(
    (key: string, action: ToastAction) => {
      const current = stackRef.current.find((entry) => entry.key === key);
      if (!current || current.exiting) return;
      // Closed first: the action may show a toast of its own, and a quick second press must not run it again.
      close(key);
      if (action.label !== "Undo") {
        void Promise.resolve()
          .then(() => action.onClick())
          .catch(() => {});
        return;
      }
      const session = sessionRef.current;
      void queue.push(async () => {
        if (session !== sessionRef.current) return false;
        const index = historyRef.current.findIndex((entry) => entry.toast === key);
        const entry = historyRef.current[index];
        // Ctrl+Z got to it first.
        if (!entry) return false;
        historyRef.current = historyRef.current.filter((other) => other !== entry);
        return runEntry(entry, true);
      });
    },
    [close, queue, runEntry],
  );

  const shownKey = shown?.key;
  const hasToast = Boolean(shown);
  // A new toast appears already in its place; moving the toast for an open pane glides with it.
  useLayoutEffect(() => {
    setMovingPlacement(false);
    setPlacement(shownKey ? measureToastPlacement() : null);
    if (!shownKey) return;
    const frame = requestAnimationFrame(() => setMovingPlacement(true));
    return () => cancelAnimationFrame(frame);
  }, [shownKey]);

  useEffect(() => {
    if (!hasToast) return;
    let frame = 0;
    let observedPane: HTMLElement | null = null;
    let observedForm: HTMLElement | null = null;
    const observer = new MutationObserver(schedule);
    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => schedule());
    const syncTargets = () => {
      const pane = document.querySelector<HTMLElement>("[data-task-pane]");
      if (pane !== observedPane) {
        if (observedPane) resizeObserver?.unobserve(observedPane);
        observedPane = pane;
        if (pane) resizeObserver?.observe(pane);
      }
      const form = pane?.querySelector<HTMLElement>('form[aria-label="New comment"]') ?? null;
      if (form !== observedForm) {
        if (observedForm) resizeObserver?.unobserve(observedForm);
        observedForm = form;
        if (form) resizeObserver?.observe(form);
      }
    };
    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        syncTargets();
        setPlacement(measureToastPlacement());
      });
    }
    syncTargets();
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-state", "style", "class"],
    });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [hasToast]);

  const [value] = useState<ToastContextValue>(() => {
    const record = (entry: { key?: string; run: () => UndoResult; restored: string }) => {
      const now = Date.now();
      const step: UndoStep = { run: entry.run, restored: entry.restored };
      actionSeqRef.current += 1;
      const seq = actionSeqRef.current;
      let key = entry.key;
      if (key) {
        historyRef.current = replaceUndo(historyRef.current, key, step, now, seq);
      } else {
        undoSeqRef.current += 1;
        key = `undo:${undoSeqRef.current}`;
        historyRef.current = addUndo(historyRef.current, key, step, now, seq);
      }
      return key;
    };
    return {
      toast: show,
      dismiss: (id) => {
        historyRef.current = forgetUndoToast(historyRef.current, id);
        update(dropToast(stackRef.current, id));
      },
      undoNewest: () => {
        if (pruneUndo(historyRef.current, Date.now()).length === 0) return false;
        const session = sessionRef.current;
        void queue.push(async () => {
          if (session !== sessionRef.current) return false;
          const taken = takeUndo(historyRef.current, Date.now());
          const entry = taken.entry;
          if (!entry) return false;
          historyRef.current = taken.history;
          const toastEntry = entry.toast
            ? stackRef.current.find((item) => item.key === entry.toast)
            : undefined;
          const wasUp = Boolean(toastEntry && !toastEntry.exiting);
          if (entry.toast) dismissEntry(entry.toast);
          return runEntry(entry, wasUp);
        });
        return true;
      },
      recordUndo: record,
      forgetUndo: (key) => {
        historyRef.current = forgetUndo(historyRef.current, key);
      },
    };
  });

  return (
    <ToastContext.Provider value={value}>
      {children}
      <section
        aria-live="polite"
        aria-label="Notifications"
        style={
          placement
            ? ({
                ...(placement.right !== null ? { right: placement.right } : {}),
                ...(placement.bottom !== null ? { bottom: placement.bottom } : {}),
              } satisfies CSSProperties)
            : undefined
        }
        className={cn(
          "pointer-events-none fixed right-[max(16px,env(safe-area-inset-right))] bottom-[max(16px,env(safe-area-inset-bottom))] left-auto z-[60] flex justify-end max-sm:left-[max(16px,env(safe-area-inset-left))] sm:max-w-md",
          movingPlacement && "transition-[right,bottom] duration-[140ms] ease-[cubic-bezier(0.16,1,0.3,1)]",
        )}
      >
        {shown && <ToastCard key={shown.key} entry={shown} onClose={close} onAction={runToastAction} />}
      </section>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}
