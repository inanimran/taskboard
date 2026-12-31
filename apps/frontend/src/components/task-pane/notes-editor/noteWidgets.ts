import type { EditorState } from "@codemirror/state";
import { type EditorView, WidgetType } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { findMentions } from "@taskboard/core/browser";
import { fileIdOf } from "../../../lib/files";
import { shortenMentionTitle } from "../../../lib/mentions";
import { focusWhileScrollable } from "../../../lib/scrollFocus";
import { stageFraction } from "../../../lib/stageFraction";
import { fileWidget, leaveSlots } from "./noteFiles";
import { decodeEntity, plainOf, type References, readLink, safeImageUrl, safeLinkUrl } from "./noteLinks";
import { isEditing, type ResolvedNoteMention, toggleCheckbox } from "./noteState";

/** How to stop watching the size of a drawn block. */
const stops = new WeakMap<HTMLElement, () => void>();

const SVG_NS = "http://www.w3.org/2000/svg";
const PIE_RADIUS = 1.875;
const PIE_CIRCUMFERENCE = 2 * Math.PI * PIE_RADIUS;

function svgEl(tag: string, attrs: Record<string, string>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/** Draws the 12px StageIcon SVG for inline mentions, matching `StageIcon.tsx` exactly. */
function buildStageSvg(mention: ResolvedNoteMention): SVGElement {
  const done = mention.status === "done";
  const empty = mention.stageEmpty;
  const index = mention.stageIndex;
  const count = mention.stageCount;
  const first = !empty && !done && (count <= 1 || index <= 0);
  const full = done || (!empty && !first && index >= count - 1);
  const resolvedColor = done
    ? "var(--tb-success)"
    : mention.stageColor?.trim() || (first || empty ? "var(--tb-ink-muted)" : "var(--tb-warning)");
  const fraction = done ? 1 : stageFraction(index, count);

  const svg = svgEl("svg", {
    viewBox: "0 0 14 14",
    "aria-hidden": "true",
    focusable: "false",
    class: "h-3 w-3 shrink-0",
  });
  if (empty && !done) {
    svg.append(
      svgEl("circle", {
        cx: "7",
        cy: "7",
        r: "5.25",
        fill: "none",
        stroke: resolvedColor,
        "stroke-width": "1.5",
      }),
    );
  }
  if (first) {
    svg.append(
      svgEl("circle", {
        cx: "7",
        cy: "7",
        r: "5.25",
        fill: "none",
        stroke: resolvedColor,
        "stroke-width": "1.5",
        pathLength: "100",
        "stroke-dasharray": "6.25 6.25",
      }),
    );
  }
  if (!empty && !first && !full) {
    svg.append(
      svgEl("circle", {
        cx: "7",
        cy: "7",
        r: "5.25",
        fill: "none",
        stroke: resolvedColor,
        "stroke-width": "1.5",
      }),
    );
  }
  if (full) {
    svg.append(svgEl("circle", { cx: "7", cy: "7", r: "6", fill: resolvedColor }));
  }
  if (!empty) {
    svg.append(
      svgEl("circle", {
        cx: "7",
        cy: "7",
        r: String(PIE_RADIUS),
        fill: "none",
        stroke: resolvedColor,
        "stroke-width": String(PIE_RADIUS * 2),
        transform: "rotate(-90 7 7)",
        style: `stroke-dasharray:${fraction * PIE_CIRCUMFERENCE} ${PIE_CIRCUMFERENCE}`,
      }),
    );
  }
  if (done) {
    svg.append(
      svgEl("path", {
        d: "M4.3 7.2 6.2 9.1 9.8 4.8",
        fill: "none",
        stroke: "var(--tb-surface)",
        "stroke-width": "1.5",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }),
    );
  }
  return svg;
}

export function createMentionElement(mention: ResolvedNoteMention): HTMLElement {
  if (mention.deleted) {
    const span = element("span", "tb-mention-deleted", mention.identifier);
    span.dataset.mentionDeleted = mention.identifier;
    span.title = "Task is in the trash";
    return span;
  }

  const fullTitle = mention.title?.trim() || "";
  const shortTitle = shortenMentionTitle(fullTitle);
  const done = mention.status === "done";
  const link = document.createElement("a");
  link.className = "tb-mention";
  link.href = `?task=${encodeURIComponent(mention.identifier)}`;
  link.dataset.mentionLink = mention.identifier;
  if (done) link.dataset.done = "true";
  link.title = fullTitle || mention.identifier;
  link.setAttribute(
    "aria-label",
    fullTitle ? `Open ${mention.identifier} ${fullTitle}` : `Open ${mention.identifier}`,
  );

  const lead = element("span", "tb-mention-lead");
  const iconWrap = element("span", "tb-mention-icon");
  iconWrap.append(buildStageSvg(mention));
  lead.append(iconWrap);
  lead.append(element("span", "tb-mention-id", mention.identifier));
  link.append(lead);
  if (shortTitle) link.append(element("span", "tb-mention-title", shortTitle));
  return link;
}

export class MentionWidget extends WidgetType {
  constructor(readonly mention: ResolvedNoteMention) {
    super();
  }
  eq(other: MentionWidget) {
    const a = this.mention;
    const b = other.mention;
    return (
      a.id === b.id &&
      a.identifier === b.identifier &&
      a.title === b.title &&
      a.status === b.status &&
      a.deleted === b.deleted &&
      a.stageIndex === b.stageIndex &&
      a.stageCount === b.stageCount &&
      a.stageColor === b.stageColor &&
      a.stageEmpty === b.stageEmpty
    );
  }
  toDOM() {
    return createMentionElement(this.mention);
  }
  ignoreEvent(event: Event) {
    if (this.mention.deleted) return false;
    return event.type === "mousedown" || event.type === "click";
  }
}

const element = (tag: string, className: string, text = "") => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
};

/** The dot or number of a list item. */
export class ListMarkWidget extends WidgetType {
  constructor(readonly number: string | null) {
    super();
  }
  eq(other: ListMarkWidget) {
    return other.number === this.number;
  }
  toDOM() {
    const mark = element(
      "span",
      this.number === null ? "tb-note-bullet" : "tb-note-number",
      this.number ?? "",
    );
    if (this.number === null) mark.setAttribute("aria-hidden", "true");
    return mark;
  }
}

export class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly editing: boolean,
    readonly label: string,
  ) {
    super();
  }
  eq(other: CheckboxWidget) {
    return other.checked === this.checked && other.editing === this.editing && other.label === this.label;
  }
  toDOM(view: EditorView) {
    const box = element("span", "tb-note-check");
    box.setAttribute("role", "checkbox");
    box.addEventListener("mousedown", (event) => {
      // Neither the focus nor the cursor moves to it.
      event.preventDefault();
    });
    box.addEventListener("click", () => toggleCheckbox(view, view.posAtDOM(box)));
    box.addEventListener("keydown", (event) => {
      if (event.key !== " " || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      toggleCheckbox(view, view.posAtDOM(box));
    });
    this.updateDOM(box);
    return box;
  }
  updateDOM(box: HTMLElement) {
    box.setAttribute("aria-checked", String(this.checked));
    box.setAttribute("aria-label", this.label || "Checkbox");
    // While editing, Tab leaves the notes instead of going through their checkboxes.
    box.tabIndex = this.editing ? -1 : 0;
    return true;
  }
  ignoreEvent() {
    return true;
  }
}

/** Text that stands for other text, such as `&` for `&amp;`. */
export class TextWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: TextWidget) {
    return other.text === this.text;
  }
  toDOM() {
    return element("span", "", this.text);
  }
  ignoreEvent() {
    return false;
  }
}

/** Pictures the owner asked for, which stay when their line is drawn again. */
const loadedImages = new WeakMap<EditorView, Set<string>>();

/** An image that is only fetched on request: loading it tells its server who reads the notes. */
function imageElement(view: EditorView, url: string, alt: string): HTMLElement {
  const source = safeImageUrl(url);
  const label = alt.trim() || "image";
  if (!source) return element("span", "tb-note-muted", `[Image: ${label}]`);
  const loaded = loadedImages.get(view) ?? new Set();
  loadedImages.set(view, loaded);
  const holder = element("span", "");
  const show = () => {
    const image = document.createElement("img");
    image.src = source;
    image.alt = alt;
    image.className = "tb-note-image";
    image.addEventListener("load", () => view.requestMeasure());
    holder.replaceChildren(image);
  };
  if (loaded.has(source)) {
    show();
    return holder;
  }
  const link = element("a", "tb-note-link", `Image: ${label} (click to load)`);
  link.setAttribute("href", source);
  link.setAttribute("data-image", "");
  link.addEventListener("mousedown", (event) => event.preventDefault());
  link.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    loaded.add(source);
    show();
    view.requestMeasure();
  });
  holder.append(link);
  return holder;
}

export class ImageWidget extends WidgetType {
  constructor(
    readonly url: string,
    readonly alt: string,
  ) {
    super();
  }
  eq(other: ImageWidget) {
    return other.url === this.url && other.alt === this.alt;
  }
  toDOM(view: EditorView) {
    return imageElement(view, this.url, this.alt);
  }
  ignoreEvent(event: Event) {
    return Boolean((event.target as Element | null)?.closest?.("a, img"));
  }
}

const INLINE_CLASSES: Record<string, string> = {
  StrongEmphasis: "tb-note-strong",
  Emphasis: "tb-note-em",
  Strikethrough: "tb-note-del",
  InlineCode: "tb-note-inline-code",
};

function appendTextWithMentions(
  parent: HTMLElement,
  text: string,
  mentions: ReadonlyMap<string, ResolvedNoteMention>,
) {
  if (!text.includes("@") || mentions.size === 0) {
    parent.append(text);
    return;
  }
  const matches = findMentions(text);
  if (matches.length === 0) {
    parent.append(text);
    return;
  }
  let cursor = 0;
  for (const match of matches) {
    const resolved = mentions.get(match.text.toUpperCase()) ?? mentions.get(match.identifier.toUpperCase());
    if (!resolved) continue;
    if (match.start > cursor) parent.append(text.slice(cursor, match.start));
    parent.append(createMentionElement(resolved));
    cursor = match.end;
  }
  if (cursor < text.length) parent.append(text.slice(cursor));
}

/** In a cell every file is a short link: a picture would make the whole table as high as itself. */
const fileElement = (view: EditorView, id: string, { from, to }: { from: number; to: number }) =>
  fileWidget({ id, name: plainOf(view.state.sliceDoc(from, to)), isPicture: false, isAlone: false }).toDOM(
    view,
  );

/** Draws the text of a table cell the way it looks in the lines around the table. */
function renderInline(
  view: EditorView,
  parent: HTMLElement,
  node: SyntaxNode,
  from: number,
  to: number,
  references: References,
  mentions: ReadonlyMap<string, ResolvedNoteMention>,
  insideLink = false,
) {
  const { state } = view;
  let at = from;
  const addText = (until: number) => {
    if (until <= at) return;
    const slice = state.sliceDoc(at, until);
    if (insideLink) parent.append(slice);
    else appendTextWithMentions(parent, slice, mentions);
    at = Math.max(at, until);
  };
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.to <= from || child.from >= to) continue;
    addText(child.from);
    const { name } = child;
    const className = INLINE_CLASSES[name];
    if (className) {
      const marks = child.getChildren(
        name === "InlineCode" ? "CodeMark" : `${name === "Strikethrough" ? name : "Emphasis"}Mark`,
      );
      const start = marks[0]?.to ?? child.from;
      const end = marks.length > 1 ? (marks.at(-1)?.from ?? child.to) : child.to;
      const el = element("span", className);
      if (name === "InlineCode") el.textContent = state.sliceDoc(start, end).replaceAll("\\|", "|");
      else renderInline(view, el, child, start, end, references, mentions, insideLink);
      parent.append(el);
    } else if (name === "Link" || name === "Autolink" || name === "URL") {
      const link = readLink(state, child, references);
      const file = link && name === "Link" ? fileIdOf(link.url) : null;
      if (link && file) {
        parent.append(fileElement(view, file, link));
      } else if (!link) {
        parent.append(state.sliceDoc(child.from, child.to));
      } else {
        const url = safeLinkUrl(link.url);
        const el = element(url ? "a" : "span", url ? "tb-note-link" : "");
        for (const [key, value] of Object.entries(url ? linkAttributes(url) : {}))
          el.setAttribute(key, value);
        if (name === "Link") renderInline(view, el, child, link.from, link.to, references, mentions, true);
        else el.textContent = state.sliceDoc(link.from, link.to);
        parent.append(el);
      }
    } else if (name === "Image") {
      const image = readLink(state, child, references);
      const { from: start, to: end } = child;
      const file = image && fileIdOf(image.url);
      parent.append(
        image && file
          ? fileElement(view, file, image)
          : image
            ? imageElement(view, image.url, state.sliceDoc(image.from, image.to))
            : state.sliceDoc(start, end),
      );
    } else if (name === "Escape") {
      parent.append(state.sliceDoc(child.from + 1, child.to));
    } else if (name === "Entity") {
      parent.append(decodeEntity(state.sliceDoc(child.from, child.to)));
    } else {
      parent.append(state.sliceDoc(child.from, child.to));
    }
    at = child.to;
  }
  addText(to);
}

export const linkAttributes = (url: string) => ({
  href: url,
  target: "_blank",
  rel: "noopener noreferrer",
});

type Cell = { from: number; to: number; node: SyntaxNode | null };

/** The cells of a row, with the empty ones, for which the syntax tree has no node. */
function cellsOf(state: EditorState, row: SyntaxNode): Cell[] {
  const cells: Cell[] = [];
  let start = row.from;
  let node: SyntaxNode | null = null;
  const end = (to: number) => {
    // What stands before the first `|` is only a cell if there is something.
    if (cells.length > 0 || node || state.sliceDoc(start, to).trim() || start > row.from) {
      cells.push({ from: node?.from ?? start, to: node?.to ?? to, node });
    }
    node = null;
  };
  for (let child = row.firstChild; child; child = child.nextSibling) {
    if (child.name === "TableCell") node = child;
    else if (child.name === "TableDelimiter") {
      end(child.from);
      start = child.to;
    }
  }
  if (node || state.sliceDoc(start, row.to).trim()) end(row.to);
  return cells;
}

export class TableWidget extends WidgetType {
  constructor(
    /** The table's lines, and where the first one starts. */
    readonly source: string,
    readonly start: number,
    readonly node: SyntaxNode,
    readonly references: References,
    readonly mentions: ReadonlyMap<string, ResolvedNoteMention>,
    readonly gap: number,
    readonly indent: number,
    readonly isNew: boolean,
  ) {
    super();
  }
  eq(other: TableWidget) {
    return (
      other.source === this.source &&
      other.references === this.references &&
      other.mentions === this.mentions &&
      other.gap === this.gap &&
      other.indent === this.indent &&
      other.isNew === this.isNew
    );
  }
  get estimatedHeight() {
    return this.gap + 31 * (this.source.split("\n").length - 1) + 1;
  }
  toDOM(view: EditorView) {
    const { state } = view;
    const holder = element("div", this.isNew ? "tb-note-grid tb-note-new" : "tb-note-grid");
    holder.style.borderTopWidth = `${this.gap}px`;
    holder.style.marginLeft = `${this.indent}px`;
    const scroller = holder.appendChild(element("div", "tb-note-grid-scroll tb-scroll-thin"));
    stops.set(holder, focusWhileScrollable(scroller, "Table"));
    const table = scroller.appendChild(document.createElement("table"));
    const rows = [...this.node.getChildren("TableHeader"), ...this.node.getChildren("TableRow")];
    const ruler = this.node.getChild("TableDelimiter") ?? this.node;
    const alignments = state
      .sliceDoc(ruler.from, ruler.to)
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((cell) => {
        const text = cell.trim();
        if (text.endsWith(":")) return text.startsWith(":") ? "center" : "right";
        return "left";
      });
    const columns = rows[0] ? cellsOf(state, rows[0]).length : 0;
    const head = table.createTHead();
    const body = table.createTBody();
    rows.forEach((row, index) => {
      const line = (index === 0 ? head : body).insertRow();
      const cells = cellsOf(state, row);
      for (let column = 0; column < columns; column += 1) {
        const cell = cells[column];
        const el = line.appendChild(document.createElement(index === 0 ? "th" : "td"));
        el.style.textAlign = alignments[column] ?? "left";
        // Counted from the table's start, so it stays right when the text above changes.
        el.dataset.at = String((cell?.to ?? row.to) - this.start);
        if (!cell?.node) continue;
        el.dataset.from = String(cell.from - this.start);
        const box = el.appendChild(element("div", "tb-table-cell"));
        renderInline(
          view,
          box.appendChild(document.createElement("div")),
          cell.node,
          cell.from,
          cell.to,
          this.references,
          this.mentions,
        );
      }
    });
    holder.addEventListener("mousedown", (event) => {
      if (
        !isEditing(view.state) ||
        event.button !== 0 ||
        (event.target as Element).closest("a, img, [data-mention-link]")
      ) {
        return;
      }
      event.preventDefault();
      view.dispatch({ selection: { anchor: tablePosition(view, holder, event.clientX, event.clientY) } });
      view.focus();
    });
    return holder;
  }
  destroy(dom: HTMLElement) {
    stops.get(dom)?.();
    leaveSlots(dom);
  }
  ignoreEvent() {
    return true;
  }
}

/** A code block without the cursor in it, which scrolls sideways by itself. */
export class CodeBlockWidget extends WidgetType {
  constructor(
    readonly lines: readonly string[],
    /** Where each line starts in the notes, counted from the start of the block. */
    readonly starts: readonly number[],
    readonly gap: number,
    readonly indent: number,
    readonly isNew: boolean,
  ) {
    super();
  }
  eq(other: CodeBlockWidget) {
    return (
      other.gap === this.gap &&
      other.indent === this.indent &&
      other.isNew === this.isNew &&
      other.lines.join("\n") === this.lines.join("\n") &&
      other.starts.join() === this.starts.join()
    );
  }
  get estimatedHeight() {
    return this.gap + 16 + this.lines.length * 20;
  }
  toDOM(view: EditorView) {
    const holder = element("div", this.isNew ? "tb-note-code-block tb-note-new" : "tb-note-code-block");
    holder.style.borderTopWidth = `${this.gap}px`;
    holder.dataset.starts = this.starts.join();
    if (this.indent) {
      holder.style.marginLeft = `${this.indent}px`;
      holder.style.setProperty("--shift", `${this.indent}px`);
    }
    const pre = holder.appendChild(element("pre", "tb-note-code-scroll tb-scroll-thin"));
    pre.appendChild(document.createElement("code")).textContent = this.lines.join("\n");
    stops.set(holder, focusWhileScrollable(pre, "Code"));
    holder.addEventListener("mousedown", (event) => {
      if (!isEditing(view.state) || event.button !== 0) return;
      event.preventDefault();
      selectInCode(view, holder, event);
    });
    return holder;
  }
  destroy(dom: HTMLElement) {
    stops.get(dom)?.();
    if (drag?.holder === dom) drag.end();
  }
  ignoreEvent() {
    return true;
  }
}

/** The selecting under way in a code block. It also ends when that block goes away. */
let drag: { holder: HTMLElement; end: () => void } | undefined;

/**
 * Puts the cursor where a drawn code block is pressed, and selects while the mouse moves. Its lines open up
 * when the button is up, so nothing moves under the pointer before that.
 */
function selectInCode(view: EditorView, holder: HTMLElement, { clientX, clientY, shiftKey }: MouseEvent) {
  const at = codePosition(view, holder, clientX, clientY);
  const anchor = shiftKey ? view.state.selection.main.anchor : at;
  const started = document.caretPositionFromPoint?.(clientX, clientY);
  const select = (head: number) => view.dispatch({ selection: { anchor, head } });
  select(at);
  view.focus();
  const move = (event: MouseEvent) => {
    const { clientX: x, clientY: y } = event;
    const isInside = document.elementFromPoint(x, y)?.closest(".tb-note-code-block") === holder;
    select(isInside ? codePosition(view, holder, x, y) : view.posAtCoords({ x, y }, false));
    const now = document.caretPositionFromPoint?.(x, y);
    if (!isInside || !started || !now || !("highlights" in CSS)) return;
    // The cursor of the editor cannot stand in here, so its selection is drawn.
    const range = document.createRange();
    range.setStart(started.offsetNode, started.offset);
    range.setEnd(now.offsetNode, now.offset);
    if (range.collapsed) {
      range.setStart(now.offsetNode, now.offset);
      range.setEnd(started.offsetNode, started.offset);
    }
    CSS.highlights.set("tb-note-drag", new Highlight(range));
  };
  const end = () => {
    drag = undefined;
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", end);
    if ("highlights" in CSS) CSS.highlights.delete("tb-note-drag");
  };
  drag?.end();
  drag = { holder, end };
  window.addEventListener("mousemove", move);
  window.addEventListener("mouseup", end);
}

/** The place in the notes that a point on a code block stands for. */
export function codePosition(view: EditorView, holder: HTMLElement, x: number, y: number): number {
  const block = view.posAtDOM(holder);
  const starts = (holder.dataset.starts ?? "").split(",").map(Number);
  const text = holder.querySelector("code")?.firstChild;
  const caret = document.caretPositionFromPoint?.(x, y);
  if (!text || caret?.offsetNode !== text) return block + (starts.at(-1) ?? 0);
  const before = (text.textContent ?? "").slice(0, caret.offset).split("\n");
  return block + (starts[before.length - 1] ?? 0) + (before.at(-1)?.length ?? 0);
}

/** The place in the notes that a point on a rendered table stands for. */
export function tablePosition(view: EditorView, holder: HTMLElement, x: number, y: number): number {
  const start = view.posAtDOM(holder);
  const cell = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-at]");
  if (!cell || !holder.contains(cell)) return start;
  const end = start + Number(cell.dataset.at);
  if (cell.dataset.from === undefined) return end;
  const from = start + Number(cell.dataset.from);
  const caret = document.caretPositionFromPoint?.(x, y);
  // Only a cell without formatting has the same characters on screen and in the text.
  const isPlain = cell.textContent === view.state.sliceDoc(from, end);
  return isPlain && caret && cell.contains(caret.offsetNode) && caret.offsetNode.nodeType === Node.TEXT_NODE
    ? from + caret.offset
    : end;
}
