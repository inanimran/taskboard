import { useEffect, useState, useSyncExternalStore } from "react";
import { cn } from "../../lib/cn";
import { currentPlace, focusedTaskId, isInPane, onSurfaceChange } from "../../lib/taskFocus";
import { HINTS, keyOf, needsHints } from "../../lib/taskKeys";
import { Kbd } from "../../ui";
import { useKeyUses } from "./hints";

const APPEAR_MS = 600;

/**
 * One quiet line below `<main>` that teaches the likeliest keys while a task has keyboard focus.
 * Reserving its 24px slot while hints are still wanted keeps rows, cards and scrollbars completely
 * uncovered and prevents any layout shift when focus moves onto a task.
 */
export function KeyHints() {
  const place = useSyncExternalStore(onSurfaceChange, currentPlace);
  const uses = useKeyUses();
  const wanted = place !== null && needsHints(place, uses);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (!wanted) return;
    let timer: number | undefined;
    const check = () => {
      const el = document.activeElement;
      const onTask = focusedTaskId() !== undefined && !isInPane(el) && el?.matches(":focus-visible");
      window.clearTimeout(timer);
      if (onTask) timer = window.setTimeout(() => setShown(true), APPEAR_MS);
      // After a moment: between two rows nothing has the focus.
      else timer = window.setTimeout(() => setShown(false), 50);
    };
    check();
    document.addEventListener("focusin", check);
    document.addEventListener("focusout", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("focusin", check);
      document.removeEventListener("focusout", check);
      setShown(false);
    };
  }, [wanted]);

  if (!wanted) return null;
  return (
    // The rows name the same keys to screen readers.
    <div
      aria-hidden="true"
      data-key-hints={shown ? "shown" : "idle"}
      className="pointer-events-none flex h-6 shrink-0 items-center overflow-hidden bg-bg px-5 text-2xs whitespace-nowrap text-ink-muted pointer-coarse:hidden"
    >
      <div
        className={cn(
          "flex items-center gap-3 transition-opacity duration-100",
          shown ? "opacity-100" : "opacity-0",
        )}
      >
        {HINTS[place].map(({ action, word }) => (
          <span key={action} className="flex items-center gap-1">
            <Kbd variant="plain" className="text-ink-secondary!">
              {keyOf(action)}
            </Kbd>
            {word}
          </span>
        ))}
      </div>
    </div>
  );
}
