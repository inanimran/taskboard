import { useEffect, useState } from "react";
import { cn } from "../lib/cn";

const sizes = {
  sm: "h-3.5 w-3.5 border-2",
  md: "h-4 w-4 border-2",
  lg: "h-6 w-6 border-2",
} as const;

export function Spinner({
  size = "md",
  label = "Loading",
  className,
  delayMs = 300,
}: {
  size?: keyof typeof sizes;
  label?: string;
  className?: string;
  delayMs?: number;
}) {
  const [visible, setVisible] = useState(() => delayMs <= 0);

  useEffect(() => {
    setVisible(delayMs <= 0);
    if (delayMs <= 0) return;
    const timer = window.setTimeout(() => setVisible(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs]);

  return (
    <span
      role="status"
      aria-label={label}
      className={cn(
        "inline-block animate-spin rounded-full border-ink-muted/35 border-t-accent",
        sizes[size],
        visible ? "tb-fade-in" : "opacity-0",
        className,
      )}
    />
  );
}

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn("animate-pulse rounded-[var(--radius-md)] bg-surface-subtle", className)}
    />
  );
}
