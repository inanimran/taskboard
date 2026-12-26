import { useEffect, useRef, useState } from "react";
import { cn } from "../lib/cn";
import type { DayRingState } from "../lib/dayRing";

/** The app's mark while there is no day to show: login, first load. The favicon is the same shape. */
const MARK_FRACTION = 0.75;
const GROW_MS = 240;
const CLOSED_MS = 600;

/**
 * The day ring: how much of today is done. Rings count, pies show stages. It is also the app's mark,
 * so without a `day` it is drawn at a fixed three quarters.
 */
export function DayRing({
  day,
  size = 16,
  className,
}: {
  day?: DayRingState | undefined;
  size?: number;
  className?: string;
}) {
  const fraction = day ? day.fraction : MARK_FRACTION;
  const quiet = day?.quiet ?? false;
  const closed = Boolean(day) && !quiet && fraction === 1;
  const known = day !== undefined;
  const before = useRef({ known, closed });
  const [celebrating, setCelebrating] = useState(false);

  // Green for a moment when the last task is done here or elsewhere, but not on a page that opens closed.
  useEffect(() => {
    const previous = before.current;
    before.current = { known, closed };
    if (!closed) {
      setCelebrating(false);
      return;
    }
    if (!previous.known || previous.closed) return;
    const start = window.setTimeout(() => setCelebrating(true), GROW_MS);
    const stop = window.setTimeout(() => setCelebrating(false), GROW_MS + CLOSED_MS);
    return () => {
      window.clearTimeout(start);
      window.clearTimeout(stop);
    };
  }, [known, closed]);

  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      className={cn("shrink-0", className)}
    >
      <circle cx="8" cy="8" r="6.75" fill="none" strokeWidth="2.5" className="stroke-border-strong" />
      <circle
        cx="8"
        cy="8"
        r="6.75"
        fill="none"
        strokeWidth="2.5"
        pathLength={1}
        strokeDasharray={`${fraction} 1`}
        opacity={fraction > 0 ? 1 : 0}
        transform="rotate(-90 8 8)"
        className={cn(
          "[transition:stroke-dasharray_240ms_ease-out,stroke_200ms_ease-out,opacity_100ms] motion-reduce:transition-none",
          quiet ? "stroke-ink-muted" : celebrating ? "stroke-success" : "stroke-accent",
        )}
      />
    </svg>
  );
}
