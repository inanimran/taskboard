import { useEffect, useState } from "react";
import { Button, Spinner } from "../../ui";

const CARD = "rounded-[var(--radius-lg)] border border-border bg-surface p-4";

/** In place of a list that has not loaded yet or could not. A quick answer never shows the spinner. */
export function ListState({
  noun,
  failed,
  retrying,
  onRetry,
}: {
  noun: string;
  failed: boolean;
  retrying: boolean;
  onRetry: () => void;
}) {
  const [isSlow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 300);
    return () => window.clearTimeout(timer);
  }, []);

  if (failed) {
    return (
      <section className={CARD}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p role="alert" className="text-sm font-medium text-danger">
              Could not load {noun}.
            </p>
            <p className="mt-0.5 text-xs text-ink-secondary">Check your connection and try again.</p>
          </div>
          <Button size="sm" variant="secondary" loading={retrying} onClick={onRetry}>
            Try again
          </Button>
        </div>
      </section>
    );
  }
  if (!isSlow) return null;
  return (
    <section className={CARD}>
      <div className="flex items-center gap-2 text-sm text-ink-secondary">
        <Spinner size="sm" />
        <span>Loading {noun}…</span>
      </div>
    </section>
  );
}
