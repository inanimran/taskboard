import type { ReactNode } from "react";
import { cn } from "../lib/cn";

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-[var(--radius-lg)] border border-border bg-surface/50 px-6 py-8 text-center",
        className,
      )}
    >
      {icon && (
        <div className="mb-2 flex h-8 w-8 items-center justify-center rounded-[var(--radius-md)] bg-surface-subtle text-ink-muted">
          {icon}
        </div>
      )}
      <p className="text-sm font-medium text-ink">{title}</p>
      {description && <p className="mt-1 max-w-xs text-xs text-ink-secondary">{description}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}
