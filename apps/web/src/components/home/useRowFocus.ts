import {
  type FocusEvent,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { focusRowElement } from "../../lib/taskFocus";

/** Marks an element j and k stop at. Its value, "task:<id>" or "entry:<id>", says what the keys act on. */
export const ROW_ATTRIBUTE = "data-home-row";
/** Rows on their way out can no longer be reached. */
export const ROWS = `[${ROW_ATTRIBUTE}]:not([inert] *)`;
export const rowKeyOf = (el: Element) => el.getAttribute(ROW_ATTRIBUTE) ?? "";

/**
 * Which row the keys act on: the one the pointer last moved to, else the focused one. Rows are read from
 * the page in reading order, so every list on Home takes part without knowing about the others.
 */
export function useRowFocus(rootRef: RefObject<HTMLElement | null>) {
  const [hovered, setHovered] = useState<string | null>(null);
  /** The focused row, while focus should be visible: not after a click. */
  const [focusShown, setFocusShown] = useState<string | null>(null);
  const hoveredRef = useRef(hovered);
  hoveredRef.current = hovered;
  const pointerRef = useRef({ x: -1, y: -1 });

  const rows = useCallback(
    () => [...(rootRef.current?.querySelectorAll<HTMLElement>(ROWS) ?? [])],
    [rootRef],
  );

  const focusElement = useCallback((el: HTMLElement | undefined) => {
    if (!el) return;
    setHovered(null);
    focusRowElement(el);
  }, []);

  const target = useCallback(() => {
    const pointed = hoveredRef.current;
    if (pointed && rows().some((el) => rowKeyOf(el) === pointed)) return pointed;
    const row = document.activeElement?.closest(`[${ROW_ATTRIBUTE}]`);
    return row ? rowKeyOf(row) : null;
  }, [rows]);

  const move = useCallback(
    (delta: number) => {
      const list = rows();
      const key = target();
      const index = list.findIndex((el) => rowKeyOf(el) === key);
      focusElement(list[index < 0 ? 0 : Math.min(list.length - 1, Math.max(0, index + delta))]);
    },
    [rows, target, focusElement],
  );

  const focusKey = useCallback(
    (key: string) => focusElement(rows().find((el) => rowKeyOf(el) === key)),
    [rows, focusElement],
  );

  const focusFirst = useCallback(() => focusElement(rows()[0]), [rows, focusElement]);

  // Scrolling brings other rows under a resting pointer; only moving it picks one.
  useEffect(() => {
    const onScroll = () => setHovered(null);
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, []);

  const onPointerMove = useCallback((event: PointerEvent<HTMLElement>, key: string) => {
    if (event.pointerType !== "mouse") return;
    const { screenX: x, screenY: y } = event;
    if (x === pointerRef.current.x && y === pointerRef.current.y) return;
    pointerRef.current = { x, y };
    setHovered(key);
  }, []);
  const clearHover = useCallback(() => setHovered(null), []);

  const onFocus = useCallback((event: FocusEvent<HTMLElement>) => {
    const el = event.currentTarget;
    const isShown = el.matches(":focus-visible");
    setFocusShown(isShown ? rowKeyOf(el) : null);
    // The keyboard is in use now, wherever the pointer still rests.
    if (isShown) {
      hoveredRef.current = null;
      setHovered(null);
    }
  }, []);
  const onBlur = useCallback(() => setFocusShown(null), []);

  return {
    /** The one row that shows its actions. */
    active: hovered ?? focusShown,
    target,
    move,
    focusKey,
    focusFirst,
    clearHover,
    rowProps: { onFocus, onBlur },
    onPointerMove,
  };
}

export type RowFocus = ReturnType<typeof useRowFocus>;
