import { X } from "lucide-react";
import {
  type CSSProperties,
  createContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { onAccountChange, onSignOut } from "../api/client";
import { cn } from "../lib/cn";
import { Button } from "./Button";
import { Kbd } from "./Kbd";
import { type ToastEntry, toastView, type UndoResult } from "./toastStack";
import { ToastStore } from "./toastStore";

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

const ToastHostContext = createContext<{
  account: ToastStore;
  setWorkspace: Dispatch<SetStateAction<ToastStore | null>>;
} | null>(null);

const variantBorder: Record<ToastVariant, string> = {
  default: "border-border-strong",
  success: "border-success/45",
  danger: "border-danger/45",
};

const EXIT_MS = 100;
const DEFAULT_MS = 5000;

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

/** The toasts on screen: those outside every workspace, and those of the workspace that is shown. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [account] = useState(() => new ToastStore());
  const [workspace, setWorkspace] = useState<ToastStore | null>(null);
  const value = useMemo(() => ({ account, setWorkspace }), [account]);

  useEffect(() => {
    const stopSignOut = onSignOut(account.clear);
    const stopAccountChange = onAccountChange(account.clear);
    return () => {
      stopSignOut();
      stopAccountChange();
    };
  }, [account]);

  return (
    <ToastHostContext.Provider value={value}>
      <ToastContext.Provider value={account}>
        {children}
        <ToastViewport account={account} workspace={workspace ?? account} />
      </ToastContext.Provider>
    </ToastHostContext.Provider>
  );
}

/** Everything below shows its toasts in `store`, which is on screen while this is. */
export function ToastScope({ store, children }: { store: ToastStore; children: ReactNode }) {
  const host = useContext(ToastHostContext);
  if (!host) throw new Error("ToastScope must be used within ToastProvider");
  const { setWorkspace } = host;
  useLayoutEffect(() => {
    store.setShown(true);
    setWorkspace(store);
    return () => {
      store.setShown(false);
      setWorkspace((current) => (current === store ? null : current));
    };
  }, [store, setWorkspace]);
  return <ToastContext.Provider value={store}>{children}</ToastContext.Provider>;
}

function ToastViewport({ account, workspace }: { account: ToastStore; workspace: ToastStore }) {
  const accountStack = useSyncExternalStore(account.subscribe, account.getStack, account.getStack);
  const workspaceStack = useSyncExternalStore(workspace.subscribe, workspace.getStack, workspace.getStack);
  const isAccountNewer = workspaceStack.length === 0 || account.touchedAt >= workspace.touchedAt;
  const store = accountStack.length > 0 && isAccountNewer ? account : workspace;
  const [placement, setPlacement] = useState<ToastPlacement | null>(null);
  const [movingPlacement, setMovingPlacement] = useState(false);

  const shown = (store === account ? accountStack : workspaceStack).at(-1);
  const exitingKey = shown?.exiting ? shown.key : undefined;
  useEffect(() => {
    if (!exitingKey) return;
    const timer = window.setTimeout(() => store.remove(exitingKey), EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [exitingKey, store]);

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

  return (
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
      {shown && <ToastCard key={shown.key} entry={shown} onClose={store.close} onAction={store.runAction} />}
    </section>
  );
}

/** Toasts of the workspace on screen, or outside every workspace of what is there. */
export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}

/** Toasts that stay while the workspace changes, for what is said about workspaces themselves. */
export function useAccountToast(): ToastContextValue {
  const host = useContext(ToastHostContext);
  if (!host) throw new Error("useAccountToast must be used within ToastProvider");
  return host.account;
}
