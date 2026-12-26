export type CaretAnchorRect = {
  left: number;
  top: number;
  bottom: number;
};

const MIRROR_PROPS = [
  "boxSizing",
  "width",
  "overflowX",
  "overflowY",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "fontStyle",
  "fontVariant",
  "fontWeight",
  "fontStretch",
  "fontSize",
  "lineHeight",
  "fontFamily",
  "textAlign",
  "textTransform",
  "textIndent",
  "letterSpacing",
  "wordSpacing",
  "tabSize",
] as const;

/**
 * Measures the viewport rectangle of character `index` inside a `<textarea>` using an off-screen
 * mirror element that reproduces the textarea's text wrapping and metrics.
 */
export function getTextareaCaretRect(textarea: HTMLTextAreaElement, index: number): CaretAnchorRect {
  const rect = textarea.getBoundingClientRect();
  const style = window.getComputedStyle(textarea);
  const mirror = document.createElement("div");

  mirror.style.position = "fixed";
  mirror.style.top = "-9999px";
  mirror.style.left = "-9999px";
  mirror.style.visibility = "hidden";
  mirror.style.pointerEvents = "none";
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.overflowWrap = "break-word";
  mirror.style.wordBreak = style.wordBreak;

  for (const prop of MIRROR_PROPS) {
    mirror.style[prop] = style[prop];
  }
  mirror.style.width = `${textarea.clientWidth + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth)}px`;

  const clamped = Math.max(0, Math.min(index, textarea.value.length));
  mirror.textContent = textarea.value.slice(0, clamped);
  const marker = document.createElement("span");
  marker.textContent = textarea.value[clamped] || "\u200b";
  mirror.appendChild(marker);

  document.body.appendChild(mirror);
  const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.4 || 20;
  const padTop = parseFloat(style.paddingTop) || 0;
  const padBottom = parseFloat(style.paddingBottom) || 0;
  const verticalPad = Math.max(0, (lineHeight - marker.offsetHeight) / 2);
  const lineTop = rect.top + marker.offsetTop - verticalPad - textarea.scrollTop;
  const lineBottom = lineTop + Math.max(marker.offsetHeight, lineHeight);
  const leftOffset = marker.offsetLeft - textarea.scrollLeft;
  document.body.removeChild(mirror);

  // When the cursor is on the first or last visible line, clear the field's border and focus ring cleanly.
  const top = lineTop <= rect.top + padTop + 2 ? rect.top : Math.max(rect.top, lineTop);
  const bottom = lineBottom >= rect.bottom - padBottom - 2 ? rect.bottom : Math.min(rect.bottom, lineBottom);
  const clampedLeft = Math.max(rect.left, Math.min(rect.right, rect.left + leftOffset));

  return {
    left: clampedLeft,
    top,
    bottom,
  };
}

/**
 * Replaces `[from, to]` in a focused `<textarea>` using native `execCommand("insertText")` so
 * the replacement is recorded as one undo step and fires React's `onChange` cleanly.
 */
export function insertTextareaMention(
  textarea: HTMLTextAreaElement,
  from: number,
  to: number,
  insert: string,
  fallbackOnChange: (nextValue: string) => void,
): void {
  if (document.activeElement !== textarea) {
    textarea.focus({ preventScroll: true });
  }
  textarea.setSelectionRange(from, to);

  const before = textarea.value;
  let inserted = false;
  try {
    inserted =
      typeof document.execCommand === "function" && document.execCommand("insertText", false, insert);
  } catch {
    inserted = false;
  }

  if (!inserted || textarea.value === before) {
    textarea.setRangeText(insert, from, to, "end");
    fallbackOnChange(textarea.value);
  }
}
