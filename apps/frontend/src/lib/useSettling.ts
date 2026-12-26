import { useEffect, useMemo, useState } from "react";
import { useReducedMotion } from "../components/board/useReducedMotion";
import { extendHold, heldUntil, latestMotion, motionOf } from "./motion";
import {
  type Lists,
  nextStepAt,
  plainView,
  type Settleable,
  type SettledView,
  settle,
  withoutMotion,
} from "./settling";

type State<T> = {
  lists: Lists<T>;
  resetKey: string;
  paused: boolean;
  view: SettledView<T>;
  /** Changes up to `since` were before this page's data; `used` has those that already moved a task. */
  since: number;
  used: ReadonlyMap<string, number>;
};

/**
 * The lists of a page as they should look right now: tasks that were just finished, moved or deleted leave
 * in their own time, and what comes in opens. Fetched data, filters and page changes show at once.
 *
 * `lists` has to be memoised: every new object counts as a change of the data. A new `resetKey` says that
 * the page itself asks for other tasks, and `paused` that something else (a drag) moves them.
 */
export function useSettling<T extends Settleable>(
  lists: Lists<T>,
  { resetKey = "", paused = false }: { resetKey?: string; paused?: boolean } = {},
): SettledView<T> {
  const reduced = useReducedMotion();
  const [state, setState] = useState<State<T>>(() => ({
    ...fresh(lists),
    resetKey,
    paused,
  }));

  // Adjusted while rendering, so a row that leaves is never missing for a frame.
  let { view } = state;
  if (state.lists !== lists || state.resetKey !== resetKey || state.paused !== paused) {
    const moved = !paused && !state.paused && state.resetKey === resetKey;
    const next = moved ? step(state, lists) : fresh(lists);
    view = next.view;
    setState({ ...next, resetKey, paused });
  }

  useEffect(() => {
    if (view.holds) extendHold();
    let timer: number | undefined;
    const schedule = () => {
      const at = nextStepAt(view, heldUntil());
      if (at === null) return;
      timer = window.setTimeout(run, Math.max(0, at - Date.now()) + 1);
    };
    const run = () => {
      // More was finished meanwhile, here or in another list: everything waits together.
      const at = nextStepAt(view, heldUntil());
      if (at !== null && at > Date.now()) return schedule();
      setState((current) => ({
        ...current,
        view: settle(current.view, current.lists, {
          noteOf: () => undefined,
          now: Date.now(),
          heldUntil: heldUntil(),
        }),
      }));
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, [view]);

  return useMemo(() => (reduced ? withoutMotion(view) : view), [view, reduced]);
}

const fresh = <T extends Settleable>(lists: Lists<T>) => ({
  lists,
  view: plainView(lists),
  since: latestMotion(),
  used: new Map<string, number>(),
});

function step<T extends Settleable>(state: State<T>, lists: Lists<T>) {
  const { since } = state;
  const noteOf = (id: string) => motionOf(id, state.used.get(id) ?? since);
  // Only the timer lets held rows go: this step may be the one that makes them wait longer.
  const view = settle(state.view, lists, { noteOf, now: Date.now(), heldUntil: Number.POSITIVE_INFINITY });
  const used = new Map(state.used);
  for (const id of view.used) used.set(id, latestMotion());
  return { lists, view, since, used };
}
