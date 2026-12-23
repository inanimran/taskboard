import { forwardRef, type TextareaHTMLAttributes } from "react";
import { cn } from "../lib/cn";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { className, invalid = false, rows = 3, ...props },
  ref,
) {
  return (
    <textarea
      ref={ref}
      rows={rows}
      aria-invalid={invalid || undefined}
      className={cn(
        "w-full rounded-[var(--radius-md)] border bg-surface px-2 py-1.5 text-sm text-ink pointer-coarse:px-3 pointer-coarse:py-2.5 pointer-coarse:text-[length:var(--tb-text-input)] pointer-coarse:leading-6",
        "placeholder:text-ink-muted transition-colors resize-y",
        "hover:border-border-strong focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30",
        "disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:opacity-50",
        invalid
          ? "border-danger focus:border-danger focus-visible:ring-danger/30"
          : "border-border-strong/80",
        className,
      )}
      {...props}
    />
  );
});
