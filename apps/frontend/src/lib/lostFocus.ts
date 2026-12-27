/** Menus, popovers and dialogs. The task pane is a dialog on phones, but never one of these. */
export const OVERLAY = "[data-tb-overlay], [role=dialog]:not([data-task-pane])";
const PANE = "[data-task-pane]";

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  // A closed select picks its options by typing, so letters there are text as well.
  return target.matches("input, textarea, select, [role=combobox], [role=textbox]");
}

/** Where the focus was before it was nowhere. */
export type FocusBefore = {
  inPane: boolean;
  isText: boolean;
  /** It was removed or disabled under the user, who neither left it nor moved on since. */
  cutOff: boolean;
};

/** Whether a row may take the focus that is nowhere now. What the open pane lost stays with the pane. */
export const rowMayTakeOver = (before: FocusBefore | null, paneOpen: boolean): boolean =>
  !(paneOpen && before?.inPane);

/** Whether keys still belong to the pane, although nothing in it has the focus any more. */
export const keysStayWithPane = (before: FocusBefore | null, paneOpen: boolean): boolean =>
  Boolean(paneOpen && before?.inPane && before.cutOff);

/** Whether keys pressed now are the rest of a text whose field went away, so they are no shortcuts. */
export const keysAreText = (before: FocusBefore | null, paneOpen: boolean): boolean =>
  keysStayWithPane(before, paneOpen) && Boolean(before?.isText);

type Last = { el: Element | null; inPane: boolean; isText: boolean; left: boolean };
let last: Last | null = null;

const isNowhere = () => {
  const active = document.activeElement;
  return !active || active === document.body || Boolean(active.closest("[inert]"));
};
const isUsable = (el: Element | null) =>
  Boolean(el?.isConnected && !el.matches(":disabled") && !el.closest("[inert]"));

const before = (): FocusBefore | null =>
  last && { inPane: last.inPane, isText: last.isText, cutOff: !last.left && !isUsable(last.el) };
const paneOpen = () => document.querySelector(`${PANE}[data-state=open]`) !== null;

export const mayFocusRow = () => rowMayTakeOver(before(), paneOpen());
export const paneKeepsKeys = () => isNowhere() && keysStayWithPane(before(), paneOpen());
export const isTypingCutOff = () => isNowhere() && keysAreText(before(), paneOpen());

if (typeof document !== "undefined") {
  document.addEventListener("focusin", ({ target }) => {
    if (!(target instanceof Element) || target.closest(OVERLAY)) return;
    const inPane = target.closest(PANE) !== null;
    last = { el: target, inPane, isText: isEditableTarget(target), left: false };
  });
  // A field that is still there a moment later was left on purpose: by Escape, or a click beside it.
  document.addEventListener("focusout", () => {
    const from = last;
    window.setTimeout(() => {
      if (from && from === last && isNowhere() && isUsable(from.el)) from.left = true;
    });
  });
  document.addEventListener(
    "pointerdown",
    ({ target }) => {
      if (!isNowhere()) return;
      const inPane = target instanceof Element && target.closest(PANE) !== null;
      last = inPane ? { el: null, inPane, isText: false, left: true } : null;
    },
    true,
  );
  // Pointing at a row picks it again, except in the middle of a text.
  document.addEventListener(
    "pointermove",
    ({ pointerType, movementX, movementY }) => {
      if (!last?.inPane || last.isText || last.left || pointerType !== "mouse") return;
      if ((movementX || movementY) && isNowhere()) last.left = true;
    },
    { passive: true },
  );
}
