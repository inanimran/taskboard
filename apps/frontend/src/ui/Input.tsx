import { forwardRef, type InputHTMLAttributes } from "react";
import { cn } from "../lib/cn";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, invalid = false, type = "text", ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      type={type}
      aria-invalid={invalid || undefined}
      className={cn(
        "h-7 w-full rounded-[var(--radius-md)] border bg-surface px-2 text-sm text-ink dark:bg-surface-hover pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-input)]",
        "placeholder:text-ink-muted transition-colors",
        "hover:border-border-strong focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30",
        "disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:opacity-50",
        invalid ? "border-danger focus:border-danger focus-visible:ring-danger/30" : "border-border-strong",
        className,
      )}
      {...props}
    />
  );
});
