import { EditorView } from "@codemirror/view";

/**
 * The look of `MarkdownContent` (see `PROSE` there) for the editor's lines. The spaces between blocks and
 * the indents come from `noteLayout.ts`. What the plain rendering uses as well is in `styles.css`.
 */
export const noteTheme = EditorView.theme({
  "&": { backgroundColor: "transparent", color: "inherit" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "inherit", overflow: "visible" },
  ".cm-content": {
    padding: "0",
    whiteSpace: "pre-wrap",
    caretColor: "var(--tb-ink)",
    minWidth: "0",
  },
  ".cm-content:focus-visible": { outline: "none" },
  ".cm-placeholder": { color: "var(--tb-ink-muted)" },
  ".cm-line": {
    position: "relative",
    boxSizing: "content-box",
    padding: "0",
    // The space above a line is a border, so its background, bars and marks start below it.
    borderTop: "0 solid transparent",
    backgroundClip: "padding-box",
  },
  // They would inherit the indent of the line they are in.
  ".cm-line > *": { textIndent: "0" },

  ".tb-note-heading": { fontWeight: "600" },
  ".tb-note-h1": { fontSize: "16px", lineHeight: "24px" },
  ".tb-note-reference": { color: "var(--tb-ink-muted)" },
  ".tb-note-code, .tb-note-fence": {
    padding: "0 12px",
    backgroundColor: "var(--tb-surface-subtle)",
    fontFamily: "var(--tb-font-mono)",
    fontSize: "12px",
    lineHeight: "20px",
  },
  ".tb-note-code.tb-note-top, .tb-note-open.tb-note-top": { paddingTop: "8px" },
  ".tb-note-open.tb-note-bottom": { paddingBottom: "8px" },
  ".tb-note-top.tb-note-bottom, .tb-note-code.tb-note-bottom": { paddingBottom: "8px" },
  ".tb-note-bottom": {
    borderBottomLeftRadius: "var(--radius-md)",
    borderBottomRightRadius: "var(--radius-md)",
  },
  ".tb-note-code-block": { position: "relative", borderTop: "0 solid transparent" },
  ".tb-note-code-scroll": {
    margin: "0",
    maxWidth: "100%",
    overflowX: "auto",
    whiteSpace: "pre",
    borderRadius: "var(--radius-md)",
    backgroundColor: "var(--tb-surface-subtle)",
    padding: "8px 12px",
    fontFamily: "var(--tb-font-mono)",
    fontSize: "12px",
    lineHeight: "20px",
  },
  ".tb-note-table": { fontFamily: "var(--tb-font-mono)", fontSize: "12px" },
  ".tb-note-mention-raw": { whiteSpace: "nowrap" },
  ".tb-note-rule:not(:has(.tb-note-syntax))::after": {
    content: '""',
    position: "absolute",
    top: "8px",
    left: "0",
    right: "0",
    height: "1px",
    backgroundColor: "var(--tb-border)",
  },
  ".tb-note-quoted": { color: "var(--tb-ink-secondary)" },
  ".tb-note-quoted::after": {
    content: '""',
    position: "absolute",
    top: "0",
    bottom: "0",
    left: "var(--quotes-at)",
    width: "var(--quotes)",
    pointerEvents: "none",
    background: "repeating-linear-gradient(to right, var(--tb-border-strong) 0 2px, transparent 2px 14px)",
  },

  ".tb-note-syntax": { color: "var(--tb-ink-muted)", fontWeight: "400" },
  ".tb-note-list-box, .tb-note-number-box, .tb-note-quote-box, .tb-note-space-box": {
    display: "inline-block",
    whiteSpace: "pre",
  },
  ".tb-note-list-box": { width: "20px", paddingLeft: "6px" },
  ".tb-note-quote-box": { width: "14px", paddingLeft: "4px" },
  ".tb-note-number-box, .tb-note-number": {
    display: "inline-block",
    boxSizing: "border-box",
    width: "40px",
    marginLeft: "-20px",
    paddingRight: "4px",
    textAlign: "right",
    whiteSpace: "pre",
    fontVariantNumeric: "tabular-nums",
  },
  ".tb-note-number-box": { paddingRight: "0" },
  ".tb-note-number": { userSelect: "none" },
  ".tb-note-bullet": {
    display: "inline-block",
    position: "relative",
    width: "20px",
    userSelect: "none",
  },
  ".tb-note-bullet::before": {
    content: '""',
    position: "absolute",
    left: "4px",
    bottom: "2px",
    width: "5px",
    height: "5px",
    borderRadius: "50%",
    backgroundColor: "currentColor",
  },

  ".tb-note-strong": { fontWeight: "600" },
  ".tb-note-em": { fontStyle: "italic" },
  ".tb-note-del": { textDecoration: "line-through" },
  ".tb-note-inline-code": {
    borderRadius: "var(--radius-sm)",
    backgroundColor: "var(--tb-surface-subtle)",
    padding: "2px 4px",
    fontFamily: "var(--tb-font-mono)",
    fontSize: "12px",
    lineHeight: "16px",
  },
  ".tb-note-link": { color: "var(--tb-accent)", textUnderlineOffset: "2px", cursor: "pointer" },
  ".tb-note-link:hover": { textDecoration: "underline" },
  ".tb-note-link-raw": { color: "var(--tb-accent)" },
  ".tb-note-muted": { color: "var(--tb-ink-muted)" },
  ".tb-note-image": {
    display: "block",
    margin: "8px 0",
    maxWidth: "100%",
    borderRadius: "var(--radius-md)",
    border: "1px solid var(--tb-border)",
  },

  ".tb-note-grid": { position: "relative", borderTop: "0 solid transparent" },
  ".tb-note-grid-scroll": { maxWidth: "100%", overflowX: "auto" },
  ".tb-note-grid table": { borderCollapse: "collapse", width: "max-content", minWidth: "100%" },
  ".tb-note-grid th, .tb-note-grid td": { border: "1px solid var(--tb-border)", padding: "4px 8px" },
  ".tb-note-grid th": { fontWeight: "600" },
  ".tb-note-grid td": { wordBreak: "normal", overflowWrap: "normal" },

  // In the gutter, so nothing moves when the marks arrive after the text.
  ".tb-note-new::before": {
    content: '""',
    position: "absolute",
    top: "0",
    bottom: "0",
    left: "calc(-10px - var(--shift, 0px))",
    width: "2px",
    borderRadius: "9999px",
    backgroundColor: "var(--tb-success)",
  },
});

/** A code block's top corners sit below the space above it, which is a border of the same line. */
export const codeTop = (gap: number) =>
  `border-top-left-radius:6px ${gap + 6}px;border-top-right-radius:6px ${gap + 6}px`;
