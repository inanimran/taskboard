import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

export interface PageStateProps {
  /** What happened, in one short sentence. */
  title: string;
  /** What to do next, in one short sentence. */
  description?: string;
  /** The single action for this state. */
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
}

/**
 * The shared state pattern: left-aligned with the page content, no box, one heading, one line and
 * one action. Used for missing pages, errors, an unreachable server and empty board lookups.
 */
export function PageState({ title, description, action, children, className }: PageStateProps) {
  return (
    <div className={cn("flex max-w-lg flex-col items-start", className)}>
      <h1 className="text-base font-semibold text-ink">{title}</h1>
      {description && <p className="mt-1 text-sm text-ink-secondary">{description}</p>}
      {action && <div className="mt-3">{action}</div>}
      {children}
    </div>
  );
}
