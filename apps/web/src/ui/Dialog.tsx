import { X } from "lucide-react";
import { Dialog as RadixDialog } from "radix-ui";
import type { ComponentPropsWithoutRef, HTMLAttributes } from "react";
import { cn } from "../lib/cn";

export const Dialog = RadixDialog.Root;

export function DialogContent({
  className,
  children,
  showClose = true,
  onEscapeKeyDown,
  ...props
}: ComponentPropsWithoutRef<typeof RadixDialog.Content> & { showClose?: boolean }) {
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="tb-overlay-anim fixed inset-0 z-50 bg-black/40" />
      <RadixDialog.Content
        data-tb-overlay="true"
        className={cn(
          "tb-pop-anim fixed left-1/2 top-1/2 z-50 w-[calc(100vw-32px)] max-w-sm -translate-x-1/2 -translate-y-1/2",
          "rounded-[var(--radius-lg)] border border-border bg-surface p-4 text-ink shadow-[var(--tb-shadow-pop)] outline-none dark:border-border-strong dark:bg-surface-subtle",
          className,
        )}
        onEscapeKeyDown={(event) => {
          // Escape while an input method composes a word only cancels that word.
          if (event.isComposing) event.preventDefault();
          else onEscapeKeyDown?.(event);
        }}
        {...props}
      >
        {children}
        {showClose && (
          <RadixDialog.Close
            aria-label="Close dialog"
            className="absolute right-3 top-3 inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-md)] text-ink-muted hover:bg-surface-hover hover:text-ink cursor-pointer"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </RadixDialog.Close>
        )}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}

export function DialogHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("mb-4 flex flex-col gap-1 pr-6", className)} {...props} />;
}

export function DialogTitle({ className, ...props }: ComponentPropsWithoutRef<typeof RadixDialog.Title>) {
  return <RadixDialog.Title className={cn("text-base font-semibold text-ink", className)} {...props} />;
}

export function DialogDescription({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof RadixDialog.Description>) {
  return <RadixDialog.Description className={cn("text-xs text-ink-secondary", className)} {...props} />;
}

export function DialogFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("mt-4 flex items-center justify-end gap-2", className)} {...props} />;
}
