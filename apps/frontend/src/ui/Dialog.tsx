import { X } from "lucide-react";
import { Dialog as RadixDialog } from "radix-ui";
import {
  type ComponentPropsWithoutRef,
  createContext,
  type HTMLAttributes,
  type RefObject,
  useContext,
  useRef,
} from "react";
import { cn } from "../lib/cn";

const DialogReturnFocusContext = createContext<RefObject<HTMLElement | null> | null>(null);

/** Radix Dialog root that remembers the control that opened it, so focus can return there. */
export function Dialog({ open, children, ...props }: ComponentPropsWithoutRef<typeof RadixDialog.Root>) {
  const previousFocus = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current && typeof document !== "undefined") {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) previousFocus.current = active;
  }
  wasOpen.current = Boolean(open);
  return (
    <DialogReturnFocusContext.Provider value={previousFocus}>
      <RadixDialog.Root open={open} {...props}>
        {children}
      </RadixDialog.Root>
    </DialogReturnFocusContext.Provider>
  );
}

export function DialogContent({
  className,
  bodyClassName,
  scrollable = true,
  children,
  showClose = true,
  onEscapeKeyDown,
  onCloseAutoFocus,
  ...props
}: ComponentPropsWithoutRef<typeof RadixDialog.Content> & {
  showClose?: boolean;
  bodyClassName?: string;
  scrollable?: boolean;
}) {
  const returnFocusTo = useContext(DialogReturnFocusContext);
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="tb-overlay-anim fixed inset-0 z-50 bg-black/40" />
      <RadixDialog.Content
        data-tb-overlay="true"
        className={cn(
          "tb-pop-anim fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-32px)] w-[calc(100vw-32px)] max-w-sm -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden",
          "rounded-[var(--radius-lg)] border border-border bg-surface text-ink shadow-[var(--tb-shadow-pop)] outline-none dark:border-border-strong dark:bg-surface-subtle",
          className,
        )}
        onEscapeKeyDown={(event) => {
          // Escape while an input method composes a word only cancels that word.
          if (event.isComposing) event.preventDefault();
          else onEscapeKeyDown?.(event);
        }}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event);
          if (event.defaultPrevented) return;
          const target = returnFocusTo?.current;
          if (target?.isConnected && !target.closest("[inert]")) {
            event.preventDefault();
            target.focus({ preventScroll: true });
          }
        }}
        {...props}
      >
        <div
          className={cn(
            scrollable
              ? "min-h-0 flex-1 overflow-y-auto overscroll-contain"
              : "flex min-h-0 flex-1 flex-col overflow-hidden",
            bodyClassName ?? "p-4",
          )}
        >
          {children}
        </div>
        {showClose && (
          <RadixDialog.Close
            aria-label="Close dialog"
            className="absolute right-3 top-3 inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-md)] text-ink-muted hover:bg-surface-hover hover:text-ink cursor-pointer pointer-coarse:right-1.5 pointer-coarse:top-1.5 pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:w-[var(--tb-control-h)]"
          >
            <X
              className="h-3.5 w-3.5 pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
              aria-hidden="true"
            />
          </RadixDialog.Close>
        )}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}

/** A side drawer on phones, built on the same dialog so focus and dismissal behave the same. */
export function DialogDrawerContent({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof RadixDialog.Content>) {
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay
        aria-hidden="true"
        className="tb-overlay-anim fixed inset-0 z-50 bg-black/40 md:hidden"
      />
      <RadixDialog.Content
        aria-modal="true"
        data-tb-overlay="true"
        className={cn(
          "tb-drawer-in fixed inset-y-0 left-0 z-50 flex w-54 max-w-[85vw] flex-col border-r border-border bg-rail text-ink outline-none md:hidden pointer-coarse:w-[var(--tb-drawer-w)] pointer-coarse:pl-[env(safe-area-inset-left)]",
          className,
        )}
        {...props}
      >
        {children}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}

export function DialogHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("mb-4 flex flex-col gap-1 pr-6 pointer-coarse:pr-10", className)} {...props} />;
}

export function DialogTitle({ className, ...props }: ComponentPropsWithoutRef<typeof RadixDialog.Title>) {
  return (
    <RadixDialog.Title
      className={cn(
        "text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)] pointer-coarse:leading-6",
        className,
      )}
      {...props}
    />
  );
}

export function DialogDescription({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof RadixDialog.Description>) {
  return (
    <RadixDialog.Description
      className={cn(
        "text-xs text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5",
        className,
      )}
      {...props}
    />
  );
}

export function DialogFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("mt-4 flex items-center justify-end gap-2", className)} {...props} />;
}
