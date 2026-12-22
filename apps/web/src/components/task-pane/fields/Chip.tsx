import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { cn } from "../../../lib/cn";

/** Two-column property row: quiet fixed-width name on the left, value aligned on the right. */
export const FIELD_ROW_CLS = "grid grid-cols-[104px_minmax(0,1fr)] items-start gap-x-2";

/** Static property name in the left column, sitting flush with the pane's content edge. */
export const FIELD_LABEL_CLS = "flex h-6 pointer-coarse:h-7 min-w-0 items-center text-xs text-ink-muted";

/** Clickable property name (e.g. a link's label): negative margin keeps the glyph on the column edge. */
export const FIELD_LABEL_BUTTON_CLS =
  "-ml-1.5 inline-flex h-6 pointer-coarse:h-7 max-w-[calc(100%+6px)] cursor-pointer items-center rounded-[var(--radius-md)] px-1.5 text-left text-xs text-ink-muted transition-colors duration-100 hover:bg-surface-hover hover:text-ink";

/** Full-width clickable value cell in the right column. No box at rest; hover shows it is interactive. */
export const FIELD_BLOCK_TRIGGER_CLS =
  "-mx-1.5 flex min-h-6 pointer-coarse:min-h-7 w-[calc(100%+12px)] cursor-pointer items-center gap-1.5 rounded-[var(--radius-md)] px-1.5 py-1 text-left text-xs text-ink transition-colors duration-100 hover:bg-surface-hover data-[state=open]:bg-surface-hover";

/** Inline clickable value inside a shared row (e.g. Stage + Priority, or Due + Reminder + Repeat). */
export const FIELD_INLINE_TRIGGER_CLS =
  "inline-flex min-h-6 pointer-coarse:min-h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-[var(--radius-md)] px-1.5 py-1 text-left text-xs text-ink transition-colors duration-100 hover:bg-surface-hover data-[state=open]:bg-surface-hover";

/** Quiet action button aligned with a column edge (`+ Add`, add dependency). */
export const FIELD_GHOST_CLS =
  "-ml-1.5 inline-flex h-6 pointer-coarse:h-7 min-w-6 cursor-pointer items-center gap-1.5 rounded-[var(--radius-md)] px-1.5 text-xs text-ink-muted transition-colors duration-100 hover:bg-surface-hover hover:text-ink data-[state=open]:bg-surface-hover data-[state=open]:text-ink";

/** Add row under the properties: same 14px icon box and 8px gap as "Add subtask". */
export const FIELD_ADD_ROW_CLS =
  "-ml-1.5 inline-flex h-6 pointer-coarse:h-7 min-w-6 cursor-pointer items-center gap-2 rounded-[var(--radius-md)] px-1.5 text-xs text-ink-muted transition-colors duration-100 hover:bg-surface-hover hover:text-ink data-[state=open]:bg-surface-hover data-[state=open]:text-ink";

export function PropertyRow({
  label,
  labelSlot,
  children,
  className,
}: {
  label?: string;
  labelSlot?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn(FIELD_ROW_CLS, className)}>
      {labelSlot ?? (
        <span className={FIELD_LABEL_CLS} title={label}>
          <span className="truncate">{label}</span>
        </span>
      )}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export interface ChipMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Long enough for a menu to fade out with its row still in place. */
const LINGER_MS = 130;

/**
 * A property that is only there while it has a value or its menu is open. It outlives the menu for a
 * moment, and hands the focus on when it goes.
 */
export function ChipSlot({
  shown,
  fallbackFocusRef,
  children,
}: {
  shown: boolean;
  fallbackFocusRef: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}) {
  const [lingering, setLingering] = useState(shown);
  const goneRef = useRef(!shown);

  useEffect(() => {
    if (shown) {
      goneRef.current = false;
      setLingering(true);
      return;
    }
    const timer = window.setTimeout(() => setLingering(false), LINGER_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);

  useEffect(() => {
    if (shown || lingering || goneRef.current) return;
    goneRef.current = true;
    if (document.activeElement === document.body) fallbackFocusRef.current?.focus({ preventScroll: true });
  }, [shown, lingering, fallbackFocusRef]);

  return shown || lingering ? children : null;
}

export type ChipAnchor = RefObject<{ getBoundingClientRect: () => DOMRect }>;

/**
 * An anchor for a menu whose trigger can disappear while it is open: it stays where the trigger last was.
 */
export function useChipAnchor(): { anchorRef: ChipAnchor; setAnchor: (el: HTMLElement | null) => void } {
  const elementRef = useRef<HTMLElement | null>(null);
  const rectRef = useRef<DOMRect | null>(null);
  const anchorRef = useRef({
    getBoundingClientRect: () => {
      if (elementRef.current?.isConnected || !rectRef.current) {
        rectRef.current = elementRef.current?.getBoundingClientRect() ?? new DOMRect();
      }
      return rectRef.current;
    },
  });
  const [setAnchor] = useState(() => (el: HTMLElement | null) => {
    if (el) elementRef.current = el;
  });
  return { anchorRef, setAnchor };
}
