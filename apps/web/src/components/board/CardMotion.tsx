import { Component, type RefObject } from "react";
import { CLOSE_MS } from "../../lib/motion";
import { isGone, type SettledView } from "../../lib/settling";

const SLIDE_MS = 160;
const AGENT_SLIDE_MS = 220;
const FILL_MS = 180;
const EASE = "cubic-bezier(.2,.8,.2,1)";
/** Between two cards of a column. */
const GAP = 8;

/** Not part of the animation, which would then have to repaint every frame. */
function atLevel(el: HTMLElement, zIndex: string, animation: Animation): void {
  el.style.zIndex = zIndex;
  const reset = () => {
    el.style.zIndex = "";
  };
  animation.finished.then(reset, reset);
}

type Props = { boardRef: RefObject<HTMLElement | null>; view: SettledView<{ id: string; status?: string }> };
type Seen = { rect: DOMRect; pie: string | null };

const pieOf = (card: Element) => card.querySelector<SVGCircleElement>("circle[style]");
const cardOf = (root: ParentNode, id: string) =>
  root.querySelector<HTMLElement>(`[data-task-id="${id}"]:not([inert])`);

/**
 * Moves the cards of a board when `useSettling` says that one leaves, comes or goes to another place: the
 * card slides over the columns while its old gap closes and its new one opens. A class, because only that
 * can measure the cards right before React changes them.
 */
export class CardMotion extends Component<Props> {
  override getSnapshotBeforeUpdate({ view: before }: Props): Map<string, Seen> | null {
    const { boardRef, view } = this.props;
    const root = boardRef.current;
    if (!root || view === before) return null;
    const isMoving =
      view.moves.length > 0 || Object.values(view.shown).some((entries) => entries.some((e) => e.state));
    if (!isMoving) return null;
    const seen = new Map<string, Seen>();
    for (const card of root.querySelectorAll<HTMLElement>("[data-task-id]")) {
      const pie = pieOf(card);
      seen.set(card.dataset.taskId ?? "", {
        rect: card.getBoundingClientRect(),
        pie: pie && getComputedStyle(pie).strokeDasharray,
      });
    }
    return seen;
  }

  override componentDidUpdate({ view: before }: Props, _state: unknown, seen: Map<string, Seen> | null) {
    if (!seen) return;
    const { view } = this.props;
    // After the focus has gone to its card, which may scroll the column.
    queueMicrotask(() => this.play(before, view, seen));
  }

  private play(before: Props["view"], view: Props["view"], seen: Map<string, Seen>) {
    const root = this.props.boardRef.current;
    if (!root) return;
    const across = new Map(view.moves.filter(({ from, to }) => from !== to).map((move) => [move.id, move]));

    // Measured before anything moves, so this is where the cards end up.
    const targets = new Map(
      [...across.keys()].flatMap((id) => {
        const card = cardOf(root, id);
        return card ? [[id, { card, rect: card.getBoundingClientRect() }] as const] : [];
      }),
    );

    for (const [key, entries] of Object.entries(view.shown)) {
      const old = new Map(before.shown[key]?.map((entry) => [entry.item.id, entry.state]));
      const changed = entries.filter(
        ({ item, state }) => (state === "closing" || state === "opening") && old.get(item.id) !== state,
      );
      if (changed.length === 0) continue;
      const elementOf = ({ item, state }: (typeof entries)[number]) =>
        state === "closing"
          ? root.querySelector<HTMLElement>(`[data-ghost="${item.id}"]`)
          : cardOf(root, item.id);
      const column = elementOf(changed[0] as (typeof entries)[number])?.closest("[data-task-list]");
      if (!column) continue;
      const options = { duration: CLOSE_MS, easing: EASE };
      const gap = entries.length > 1 ? GAP : 0;
      // A long column scrolls, so its height says nothing: there the cards below slide, which costs no layout.
      const isLong = column.scrollHeight > column.clientHeight + 1;
      for (const entry of changed) {
        const el = elementOf(entry);
        if (!el) continue;
        const isClosing = entry.state === "closing";
        if (el.hasAttribute("data-spacer")) {
          el.style.height = `${seen.get(entry.item.id)?.rect.height ?? 0}px`;
        }
        const margin = `${-el.offsetHeight - gap}px`;
        const hidden = isClosing || !across.has(entry.item.id) ? 0 : 1;
        if (isClosing && isLong) el.style.marginBottom = margin;
        const [open, closed] = [
          { opacity: 1, ...(isLong ? {} : { marginBottom: "0px" }) },
          { opacity: hidden, ...(isLong ? {} : { marginBottom: margin }) },
        ];
        atLevel(
          el,
          "-1",
          el.animate(isClosing ? [open, closed] : [closed, open], {
            ...options,
            fill: isClosing ? "forwards" : "none",
          }),
        );
      }
      if (isLong) this.slideInColumn(root, entries, seen, CLOSE_MS);
    }

    const view_ = root.getBoundingClientRect();
    const isVisible = (rect: DOMRect) =>
      rect.top >= view_.top - 1 &&
      rect.bottom <= view_.bottom + 1 &&
      rect.right > view_.left &&
      rect.left < view_.right;
    for (const [id, { kind }] of across) {
      const start = seen.get(id);
      const end = targets.get(id);
      if (!start || !end || !isVisible(start.rect) || !isVisible(end.rect)) continue;
      const duration = kind === "agent" ? AGENT_SLIDE_MS : SLIDE_MS;
      const copy = end.card.cloneNode(true) as HTMLElement;
      for (const name of ["id", "data-task-id", "tabindex", "role"]) copy.removeAttribute(name);
      copy.inert = true;
      Object.assign(copy.style, {
        position: "fixed",
        left: `${end.rect.left}px`,
        top: `${end.rect.top}px`,
        width: `${end.rect.width}px`,
        height: `${end.rect.height}px`,
        zIndex: "30",
        pointerEvents: "none",
      });
      document.body.append(copy);
      end.card.animate([{ opacity: 0 }, { opacity: 0 }], duration);
      for (const card of [copy, end.card]) {
        const pie = pieOf(card);
        if (pie && start.pie) {
          pie.animate(
            [{ strokeDasharray: start.pie }, { strokeDasharray: getComputedStyle(pie).strokeDasharray }],
            {
              duration: FILL_MS,
              easing: "ease-out",
            },
          );
        }
      }
      const slide = copy.animate(
        [
          {
            transform: `translate(${start.rect.left - end.rect.left}px, ${start.rect.top - end.rect.top}px)`,
          },
          { transform: "none" },
        ],
        { duration, easing: EASE },
      );
      const remove = () => copy.remove();
      slide.finished.then(remove, remove);
    }

    // Within a column, the card and the ones it passed trade places.
    for (const { id, to, kind } of view.moves.filter((move) => move.from === move.to)) {
      this.slideInColumn(root, view.shown[to] ?? [], seen, kind === "agent" ? AGENT_SLIDE_MS : SLIDE_MS, id);
    }
  }

  /** Slides the cards of a column from where they were seen to where they are now. */
  private slideInColumn(
    root: HTMLElement,
    entries: Props["view"]["shown"][string],
    seen: Map<string, Seen>,
    duration: number,
    onTop?: string,
  ) {
    const shifts = entries.flatMap((entry) => {
      if (isGone(entry) || entry.state) return [];
      const card = cardOf(root, entry.item.id);
      const start = seen.get(entry.item.id);
      if (!card || !start) return [];
      const { top, bottom } = card.getBoundingClientRect();
      const shift = start.rect.top - top;
      const isOut = Math.max(bottom, start.rect.bottom) < 0 || Math.min(top, start.rect.top) > innerHeight;
      return Math.abs(shift) < 1 || isOut ? [] : [{ card, shift, isOnTop: entry.item.id === onTop }];
    });
    for (const { card, shift, isOnTop } of shifts) {
      const slide = card.animate([{ transform: `translateY(${shift}px)` }, { transform: "none" }], {
        duration,
        easing: EASE,
      });
      if (isOnTop) atLevel(card, "1", slide);
    }
  }

  override render() {
    return null;
  }
}
