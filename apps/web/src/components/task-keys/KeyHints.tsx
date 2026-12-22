import { useEffect, useState, useSyncExternalStore } from "react";
import { currentPlace, focusedTaskId, isInPane, onSurfaceChange } from "../../lib/taskFocus";
import { HINTS, keyOf, needsHints } from "../../lib/taskKeys";
import { Kbd } from "../../ui";
import { useKeyUses } from "./hints";

const APPEAR_MS = 600;

/** One quiet line that teaches the likeliest keys while a task has the keyboard focus. */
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

  const [raised, setRaised] = useState(0);
  useEffect(() => {
    if (!shown || !wanted) {
      setRaised(0);
      return;
    }
    let frame = 0;
    const measure = () => {
      const scroller = document.querySelector<HTMLElement>("[data-kanban-scroller]");
      const sideways = Boolean(scroller && scroller.scrollWidth > scroller.clientWidth + 1);
      const gutter = scroller && sideways ? scroller.offsetHeight - scroller.clientHeight : 0;
      setRaised(Math.max(gutter, 0));
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    schedule();
    window.addEventListener("resize", schedule);
    const scroller = document.querySelector<HTMLElement>("[data-kanban-scroller]");
    const observer = scroller ? new MutationObserver(schedule) : null;
    if (scroller && observer) observer.observe(scroller, { childList: true });
    const resize = scroller && typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    if (scroller && resize) resize.observe(scroller);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
      resize?.disconnect();
    };
  }, [shown, wanted]);

  if (!shown || !wanted) return null;
  return (
    // The rows name the same keys to screen readers.
    <div
      aria-hidden="true"
      style={raised ? { bottom: raised } : undefined}
      className="tb-fade-in pointer-events-none absolute bottom-0 left-0 z-10 flex h-6 items-center gap-3 rounded-tr-[var(--radius-md)] bg-bg pr-3 pl-5 text-2xs text-ink-muted pointer-coarse:hidden"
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
  );
}
