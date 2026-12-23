import { type ButtonHTMLAttributes, forwardRef } from "react";
import { cn } from "../lib/cn";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  iconOnly?: boolean;
  loading?: boolean;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary: "bg-accent-solid text-accent-ink border border-transparent hover:bg-accent-solid-hover",
  secondary:
    "bg-surface text-ink border border-border-strong hover:bg-surface-hover active:bg-surface-active",
  ghost:
    "bg-transparent text-ink-secondary border border-transparent hover:bg-surface-hover hover:text-ink active:bg-surface-active",
  danger: "bg-danger-solid text-accent-ink border border-transparent hover:bg-danger-solid-hover",
};

const sizeClasses: Record<ButtonSize, { default: string; iconOnly: string }> = {
  sm: {
    default:
      "h-6 px-2 text-xs gap-1.5 rounded-[var(--radius-md)] pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:gap-2 pointer-coarse:[&>svg]:h-[var(--tb-icon-sm)] pointer-coarse:[&>svg]:w-[var(--tb-icon-sm)]",
    iconOnly:
      "h-6 w-6 p-0 rounded-[var(--radius-md)] pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:w-[var(--tb-control-h)] pointer-coarse:[&>svg]:h-[var(--tb-icon)] pointer-coarse:[&>svg]:w-[var(--tb-icon)]",
  },
  md: {
    default:
      "h-7 px-3 text-sm gap-1.5 rounded-[var(--radius-md)] pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:px-4 pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:gap-2 pointer-coarse:[&>svg]:h-[var(--tb-icon-sm)] pointer-coarse:[&>svg]:w-[var(--tb-icon-sm)]",
    iconOnly:
      "h-7 w-7 p-0 rounded-[var(--radius-md)] pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:w-[var(--tb-control-h)] pointer-coarse:[&>svg]:h-[var(--tb-icon)] pointer-coarse:[&>svg]:w-[var(--tb-icon)]",
  },
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    className,
    variant = "secondary",
    size = "md",
    iconOnly = false,
    loading = false,
    disabled,
    type = "button",
    children,
    ...props
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        "inline-flex shrink-0 items-center justify-center font-medium transition-[background-color,border-color,color,transform] duration-100 active:scale-[0.98] select-none cursor-pointer",
        "disabled:opacity-50 disabled:pointer-events-none",
        variantClasses[variant],
        iconOnly ? sizeClasses[size].iconOnly : sizeClasses[size].default,
        className,
      )}
      {...props}
    >
      {loading && (
        <span
          aria-hidden="true"
          className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
        />
      )}
      {children}
    </button>
  );
});
