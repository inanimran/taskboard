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
import { cn } from "../lib/cn";
import { Button } from "./Button";
import { Kbd } from "./Kbd";
import { addToast, dropToast, type ToastEntry, toastView } from "./toastStack";

export type ToastVariant = "default" | "success" | "danger";

export type ToastAction = {
  label: string;
  onClick: () => void;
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
  group?: { key: string; title: (count: number) => ReactNode };
};

type ToastContextValue = {
  toast: (input: ToastInput) => string;
  dismiss: (id: string) => void;
  /** Presses Undo on the toast that is up. Returns false when it has none. */
  undoNewest: () => boolean;
};

const ToastContext = createContext<ToastContextValue | null>(null);

const variantBorder: Record<ToastVariant, string> = {
  default: "border-border-strong",
  success: "border-success/45",
  danger: "border-danger/45",
};

const EXIT_MS = 100;
const DEFAULT_MS = 5000;

/** Keeps the focus where it is: the button goes away with its toast. */
const keepFocus = (event: { preventDefault: () => void }) => event.preventDefault();

function ToastCard({ entry, onClose }: { entry: ToastEntry; onClose: (key: string) => void }) {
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
    // Closed first: the action may show a toast of its own.
    onClose(key);
    chosen.onClick();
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
  const seqRef = useRef(0);

  const update = useCallback((next: ToastEntry[]) => {
    stackRef.current = next;
    setStack(next);
  }, []);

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

  const [value] = useState<ToastContextValue>(() => ({
    toast: (input) => {
      seqRef.current += 1;
      const id = input.id ?? `toast-${seqRef.current}`;
      update(addToast(stackRef.current, { ...input, id }));
      return id;
    },
    dismiss: (id) => update(dropToast(stackRef.current, id)),
    undoNewest: () => {
      const top = stackRef.current.at(-1);
      const action = top && !top.exiting ? toastView(top).action : undefined;
      if (!top || action?.label !== "Undo") return false;
      // Closed first: the undo may show a toast of its own.
      close(top.key);
      action.onClick();
      return true;
    },
  }));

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
        {shown && <ToastCard key={shown.key} entry={shown} onClose={close} />}
      </section>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}
