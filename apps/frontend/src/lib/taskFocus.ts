import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { mayFocusRow, OVERLAY } from "./lostFocus";
import type { TaskPlace } from "./taskKeys";

/** `data-task-id` marks everything that is about a task; what can have the focus among it is its row. */
const ROWS = ":is([data-task-id][tabindex], button[data-task-id]):not([inert], [inert] *)";

/** The task the element with the focus belongs to. */
export const focusedTaskId = (): string | undefined =>
  document.activeElement?.closest<HTMLElement>("[data-task-id]")?.dataset.taskId;

export const isInPane = (el: Element | null) => Boolean(el?.closest("[data-task-pane]"));

export function rowOf(id: string, root: ParentNode = document): HTMLElement | null {
  return root.querySelector<HTMLElement>(`${ROWS}[data-task-id="${CSS.escape(id)}"]`);
}

export const rowsIn = (root: ParentNode | null): HTMLElement[] => [
  ...(root?.querySelectorAll<HTMLElement>(ROWS) ?? []),
];

export function focusRowElement(el: HTMLElement | null | undefined): boolean {
  if (!el) return false;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "nearest", inline: "nearest" });
  return true;
}

export type Direction = "left" | "right" | "up" | "down";

/** What a page with tasks offers the shared keys. */
export type TaskSurface = {
  place: Exclude<TaskPlace, "pane">;
  /** The row under a moved pointer, for pages where the keys act on it. */
  pointed?: () => string | null;
  /** Puts the focus on the task `direction` of the focused one; without one, on the first that makes sense. */
  step: (direction: Direction) => void;
  /** Moves the task itself. Returns what to tell a screen reader, or null when it cannot go there. */
  move?: (id: string, direction: Direction) => string | null;
  select?: (id: string) => void;
  /** Whether the keys belong to something else right now: a card that is being carried. */
  busy?: () => boolean;
  /** Puts the focus back on the row that last had it, or on what took its place. */
  restoreFocus: () => boolean;
};

let surface: TaskSurface | null = null;
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};

export const currentSurface = () => surface;
/** Puts the focus that is nowhere back on a row, unless the open pane lost it. */
export function restoreRowFocus(): void {
  if (mayFocusRow()) surface?.restoreFocus();
}
export const currentPlace = () => surface?.place ?? null;
export function onSurfaceChange(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Announces a page to the shared keys while it is on screen. */
export function useTaskSurface(next: TaskSurface): void {
  const latest = useRef(next);
  latest.current = next;
  const { place, pointed, move, select } = next;
  const [hasPointed, hasMove, hasSelect] = [pointed, move, select].map(Boolean);
  useEffect(() => {
    const own: TaskSurface = {
      place,
      step: (direction) => latest.current.step(direction),
      restoreFocus: () => latest.current.restoreFocus(),
      busy: () => latest.current.busy?.() ?? false,
      ...(hasPointed ? { pointed: () => latest.current.pointed?.() ?? null } : {}),
      ...(hasMove ? { move: (id, direction) => latest.current.move?.(id, direction) ?? null } : {}),
      ...(hasSelect ? { select: (id) => latest.current.select?.(id) } : {}),
    };
    surface = own;
    changed();
    return () => {
      if (surface !== own) return;
      surface = null;
      changed();
    };
  }, [place, hasPointed, hasMove, hasSelect]);
}

const FOLLOW_MS = 1500;
let followed: { id: string; until: number } | null = null;

/** The focus goes along with this task when it changes its list, instead of on to the next one. */
export function followTask(id: string): void {
  followed = { id, until: Date.now() + FOLLOW_MS };
}

type Held = {
  el: HTMLElement;
  key: string;
  list: Element | null;
  order: Array<{ key: string; list: Element | null }>;
};

/**
 * Keeps the focus on the page's rows. When the focused one leaves, whoever changed it, the focus goes to the
 * one after it in its list (`data-task-list`), else the one before it, else the nearest one elsewhere.
 * Call it in the component that renders whenever rows come or go.
 */
export function useKeptFocus(
  rootRef: RefObject<HTMLElement | null>,
  {
    selector = ROWS,
    keyOf = (el: HTMLElement) => el.dataset.taskId ?? "",
    fallbackRef,
    focusMissing,
  }: {
    selector?: string;
    keyOf?: (el: HTMLElement) => string;
    fallbackRef?: RefObject<HTMLElement | null>;
    /** Focuses a followed row outside the rendered part of a long list; false when it isn't there at all. */
    focusMissing?: (key: string) => boolean;
  } = {},
) {
  const heldRef = useRef<Held | null>(null);
  const optionsRef = useRef({ selector, keyOf, fallbackRef, focusMissing });
  optionsRef.current = { selector, keyOf, fallbackRef, focusMissing };

  const api = useMemo(() => {
    const rows = () => [
      ...(rootRef.current?.querySelectorAll<HTMLElement>(optionsRef.current.selector) ?? []),
    ];
    const describe = (el: HTMLElement) => ({
      key: optionsRef.current.keyOf(el),
      list: el.closest("[data-task-list]"),
    });
    /** Whether the focus goes along with this row, which is somewhere in the list that isn't drawn. */
    const goesAlong = (held: Held) =>
      Boolean(
        followed &&
          followed.until > Date.now() &&
          held.key.endsWith(followed.id) &&
          !rows().some((el) => optionsRef.current.keyOf(el) === held.key) &&
          optionsRef.current.focusMissing?.(held.key),
      );
    /** The row, or what comes nearest to where it was. */
    const nearest = (held: Held): HTMLElement | undefined => {
      const now = new Map(rows().map((el) => [optionsRef.current.keyOf(el), el]));
      const same = now.get(held.key);
      const isFollowed = followed && followed.until > Date.now() && held.key.endsWith(followed.id);
      if (same && (isFollowed || same.closest("[data-task-list]") === held.list)) return same;
      const at = held.order.findIndex(({ key }) => key === held.key);
      const after = held.order.slice(at + 1);
      const before = held.order.slice(0, Math.max(0, at)).reverse();
      const inList = ({ list }: { list: Element | null }) => list === held.list;
      const candidates = [...after.filter(inList), ...before.filter(inList), ...after, ...before];
      const found = candidates.find(({ key }) => key !== held.key && now.has(key));
      return (found && now.get(found.key)) ?? same ?? optionsRef.current.fallbackRef?.current ?? undefined;
    };
    return { rows, describe, nearest, goesAlong };
  }, [rootRef]);

  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      // A menu for the row or the pane that shows it: the row stays the one to go back to.
      if (target.closest(OVERLAY) || (isInPane(target) && !isInPane(rootRef.current))) return;
      const inRoot = rootRef.current?.contains(target);
      const { selector } = optionsRef.current;
      const row = inRoot
        ? (target.closest<HTMLElement>(selector) ??
          target.closest("li, [data-task-row]")?.querySelector<HTMLElement>(selector))
        : null;
      heldRef.current = row ? { el: row, ...api.describe(row), order: api.rows().map(api.describe) } : null;
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, [rootRef, api]);

  // No dependencies: any render can be the one that took the row away.
  useLayoutEffect(() => {
    const held = heldRef.current;
    if (!held) return;
    if (held.el.isConnected && !held.el.closest("[inert]")) {
      held.order = api.rows().map(api.describe);
      return;
    }
    let timer: number | undefined;
    const settle = (triesLeft: number) => {
      const active = document.activeElement;
      if (heldRef.current !== held) return;
      if (active && active !== document.body && !active.closest("[inert]")) {
        // A menu or the palette that did it is still closing.
        if (active.closest(OVERLAY) && triesLeft > 0) timer = window.setTimeout(settle, 50, triesLeft - 1);
        return;
      }
      if (!isInPane(rootRef.current) && !mayFocusRow()) return;
      if (!api.goesAlong(held) && !focusRowElement(api.nearest(held))) heldRef.current = null;
    };
    settle(20);
    return () => window.clearTimeout(timer);
  });

  return useMemo(
    () => ({
      restore: () => {
        const held = heldRef.current;
        return held ? focusRowElement(api.nearest(held)) : false;
      },
    }),
    [api],
  );
}
