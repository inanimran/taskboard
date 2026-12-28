import { AlertCircle } from "lucide-react";
import type { ReactNode } from "react";

/** The shared danger-soft alert used in auth and account forms. */
export function FormAlert({ children, retryAfter }: { children: ReactNode; retryAfter?: number }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-[var(--radius-md)] border border-danger/35 bg-danger-soft px-3 py-2 text-sm text-danger pointer-coarse:text-[length:var(--tb-text-body)]"
    >
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0">
        <div>{children}</div>
        {retryAfter !== undefined && retryAfter > 0 && (
          <p className="mt-0.5 text-xs tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]">
            Retry available in {retryAfter}s.
          </p>
        )}
      </div>
    </div>
  );
}
