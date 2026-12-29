import type { ReactNode } from "react";

/** The title of a settings page, with what it is about and its buttons. */
export function PageHeading({
  title,
  count,
  children,
  actions,
}: {
  title: string;
  /** How many there are, once known. */
  count?: string | null;
  /** The lines below the title. */
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <h1 className="flex flex-wrap items-baseline gap-2 text-xl font-semibold tracking-tight text-ink pointer-coarse:text-[length:var(--tb-text-title)] pointer-coarse:leading-7">
          <span>{title}</span>
          {count && (
            <span className="text-xs font-normal tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
              {count}
            </span>
          )}
        </h1>
        {children && (
          <div className="mt-0.5 space-y-0.5 text-xs text-ink-secondary pointer-coarse:mt-1.5 pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5">
            {children}
          </div>
        )}
      </div>
      {actions && (
        <div className="flex shrink-0 items-center gap-2 max-sm:*:flex-auto *:whitespace-nowrap">
          {actions}
        </div>
      )}
    </div>
  );
}
