import type { ReactNode } from "react";
import { cn } from "../../lib/cn";

/**
 * Opens and closes its content by height and opacity. `appear` also opens it when it is first
 * rendered, for things that arrive while the page is up.
 */
export function Collapse({
  open,
  appear = false,
  className,
  children,
}: {
  open: boolean;
  appear?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      inert={!open}
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-[160ms] ease-[cubic-bezier(.16,1,.3,1)]",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        appear && "starting:grid-rows-[0fr] starting:opacity-0",
        className,
      )}
    >
      <div className="min-h-0 min-w-0 overflow-hidden">{children}</div>
    </div>
  );
}
