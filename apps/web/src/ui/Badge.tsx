import type { HTMLAttributes } from "react";
import { cn } from "../lib/cn";

export type BadgeVariant = "neutral" | "accent" | "danger" | "warning" | "success";

export const PILL_CLASS =
  "relative inline-flex h-5 items-center gap-1 rounded-full border px-1.5 text-2xs leading-4 whitespace-nowrap";

export interface BadgeProps extends Omit<HTMLAttributes<HTMLSpanElement>, "color"> {
  variant?: BadgeVariant;
  /** Optional CSS color for board labels/stages; renders a neutral pill with a color dot (or muted dot when null). */
  color?: string | null;
}

const variantClasses: Record<BadgeVariant, string> = {
  neutral: "border-border bg-surface-subtle text-ink-secondary",
  accent: "border-transparent bg-accent-soft text-accent",
  danger: "border-transparent bg-danger-soft text-danger",
  warning: "border-transparent bg-warning-soft text-warning",
  success: "border-transparent bg-success-soft text-success",
};

export function Badge({ className, variant = "neutral", color, style, children, ...props }: BadgeProps) {
  const showDot = color !== undefined;
  return (
    <span
      style={style}
      className={cn(PILL_CLASS, "font-medium", variantClasses[showDot ? "neutral" : variant], className)}
      {...props}
    >
      {showDot && (
        <span
          aria-hidden="true"
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-ink-muted"
          style={color ? { backgroundColor: color } : undefined}
        />
      )}
      {children}
    </span>
  );
}
