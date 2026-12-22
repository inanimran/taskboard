import { useEffect, useState } from "react";
import { extendHold, heldUntil, motionOf } from "../../lib/motion";

/** `done`: its task was just finished; it shows a check until it leaves with the others. */
export type Present<T> = { item: T; leaving: boolean; done?: boolean };

/** How long a leaving item stays rendered; `Collapse` closes in the same time. */
export const LEAVE_MS = 160;

/** The new items in their order, with the ones that just went still in their old places. */
export function mergePresence<T>(
  shown: ReadonlyArray<Present<T>>,
  items: readonly T[],
  keyOf: (item: T) => string,
): Array<Present<T>> {
  const keys = new Set(items.map(keyOf));
  const next = items.map((item) => ({ item, leaving: false }));
  shown.forEach(({ item }, index) => {
    if (keys.has(keyOf(item))) return;
    const above = shown[index - 1];
    const at = above ? next.findIndex((other) => keyOf(other.item) === keyOf(above.item)) + 1 : 0;
    next.splice(at, 0, { item, leaving: true });
  });
  return next;
}

/**
 * Keeps items rendered for a moment after they leave the list, so they can close instead of vanish. Those
 * whose task was just finished first wait with the rows that show its check, see `useSettling`.
 * `items` has to be memoised: every new array counts as a change.
 */
export function usePresence<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  taskIdOf: (item: T) => string,
): Array<Present<T>> {
  const [state, setState] = useState(() => ({ items, shown: mergePresence<T>([], items, keyOf) }));
  let { shown } = state;
  if (state.items !== items) {
    const before = new Map(shown.map((entry) => [keyOf(entry.item), entry]));
    shown = mergePresence(shown, items, keyOf).map((entry) => {
      if (!entry.leaving) return entry;
      const was = before.get(keyOf(entry.item));
      const done = was?.leaving ? was.done : motionOf(taskIdOf(entry.item))?.kind === "complete";
      return done ? { ...entry, leaving: was?.leaving ?? false, done } : entry;
    });
    setState({ items, shown });
  }
  useEffect(() => {
    const isWaiting = shown.some((entry) => entry.done && !entry.leaving);
    if (!isWaiting && !shown.some((entry) => entry.leaving)) return;
    if (isWaiting) extendHold();
    let timer: number | undefined;
    const schedule = () => {
      timer = window.setTimeout(run, isWaiting ? Math.max(0, heldUntil() - Date.now()) + 1 : LEAVE_MS);
    };
    const run = () => {
      if (isWaiting && heldUntil() > Date.now()) return schedule();
      setState((now) => ({
        ...now,
        shown: isWaiting
          ? now.shown.map((entry) => (entry.done ? { ...entry, leaving: true } : entry))
          : now.shown.filter((entry) => !entry.leaving),
      }));
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, [shown]);
  return shown;
}
