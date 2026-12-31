import { type EditorState, type Extension, type Range, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import type { SyntaxNode, SyntaxNodeRef, Tree } from "@lezer/common";
import { fileIdOf } from "../../../lib/files";
import { fileWidget } from "./noteFiles";
import { LIST_INDENT, type LineLook, QUOTE_INDENT } from "./noteLayout";
import { decodeEntity, type LinkParts, plainOf, readLink, safeLinkUrl } from "./noteLinks";
import { notePreview } from "./noteState";
import { codeTop } from "./noteTheme";
import {
  CheckboxWidget,
  CodeBlockWidget,
  ImageWidget,
  ListMarkWidget,
  linkAttributes,
  MentionWidget,
  TableWidget,
  TextWidget,
} from "./noteWidgets";

const HIDDEN = Decoration.replace({});
const mark = (className: string) => Decoration.mark({ class: className });
const SYNTAX = mark("tb-note-syntax");
const RAW_LINK = mark("tb-note-link-raw");
const RAW_MENTION = mark("tb-note-mention-raw");
const LIST_BOX = mark("tb-note-syntax tb-note-list-box");
const NUMBER_BOX = mark("tb-note-syntax tb-note-number-box");
const QUOTE_BOX = mark("tb-note-syntax tb-note-quote-box");
const INLINE: Record<string, Decoration> = {
  StrongEmphasis: mark("tb-note-strong"),
  Emphasis: mark("tb-note-em"),
  Strikethrough: mark("tb-note-del"),
};
const CODE = mark("tb-note-inline-code");
const BULLET = new ListMarkWidget(null);

/* Tables and code blocks, whose rendered form replaces whole lines. Those decorations can't come from a view
 * plugin. The one with the cursor is text of the editor, whose long lines wrap. */

/** Where the code starts on the lines of a block that lists or quotes set in, by line number. */
function codeStartsIn(state: EditorState, block: SyntaxNode): Map<number, number> {
  const starts = new Map<number, number>();
  for (let child = block.firstChild; child; child = child.nextSibling) {
    const line = state.doc.lineAt(child.from).number;
    if (child.name !== "QuoteMark" && !starts.has(line)) starts.set(line, child.from);
  }
  return starts;
}

/** A longer code block, such as a pasted log, stays lines of the editor, which wrap. */
const DRAWN_CODE_LINES = 500;

/** The lines of a code block without its fences, and where each starts, counted from the block's first line. */
function readCode(state: EditorState, tree: Tree, looks: readonly LineLook[], first: number, last: number) {
  const { doc } = state;
  const { from, text } = doc.line(first);
  const inset = /^\s*/.exec(text)?.[0].length ?? 0;
  let node = tree.resolveInner(from + inset, 1);
  while (node.name !== "FencedCode" && node.name !== "CodeBlock" && node.parent) node = node.parent;
  // Behind a list mark there is no room for a block; it stays as written.
  if (!node.parent || doc.lineAt(node.from).number !== first || node.from > from + inset) return null;
  const written = codeStartsIn(state, node);
  const lines: string[] = [];
  const starts: number[] = [];
  for (let number = first; number <= last; number += 1) {
    if (looks[number - 1]?.kind === "fence") continue;
    const line = doc.line(number);
    const start = Math.min(written.get(number) ?? line.from, line.to);
    lines.push(state.sliceDoc(start, line.to));
    starts.push(start - from);
  }
  return { lines, starts };
}

function buildBlocks(state: EditorState): DecorationSet {
  const { tree, looks, raw, references, newLines, mentions } = state.field(notePreview);
  const ranges: Range<Decoration>[] = [];
  for (let number = 1; number <= looks.length; number += 1) {
    const look = looks[number - 1];
    if (!look?.block) continue;
    const { first, last } = look.block;
    if (look.kind === "table") {
      number = last;
      if (raw?.first === first) continue;
      const start = state.doc.line(first);
      const end = state.doc.line(last);
      // Behind a list mark there is no room for one; it stays as written.
      const inset = /^[\s>]*/.exec(start.text)?.[0].length ?? 0;
      let node = tree.resolveInner(start.from + inset, 1);
      while (node.name !== "Table" && node.parent) node = node.parent;
      if (node.name !== "Table" || node.from !== start.from + inset) continue;
      const source = state.sliceDoc(start.from, end.to);
      let isNew = false;
      for (let line = first; line <= last; line += 1) {
        if (newLines.has(line)) {
          isNew = true;
          break;
        }
      }
      const widget = new TableWidget(
        source,
        start.from,
        node,
        references,
        mentions,
        look.gap,
        look.indent,
        isNew,
      );
      ranges.push(Decoration.replace({ widget, block: true }).range(start.from, end.to));
    } else if (!look.quotes) {
      number = last;
      // The editor draws only the lines in sight, a block all of them.
      if (raw?.first === first || last - first >= DRAWN_CODE_LINES) continue;
      const block = readCode(state, tree, looks, first, last);
      if (!block) continue;
      const isNew = Array.from({ length: last - first + 1 }, (_, at) => first + at).some((line) =>
        newLines.has(line),
      );
      const widget = new CodeBlockWidget(block.lines, block.starts, look.gap, look.indent, isNew);
      ranges.push(
        Decoration.replace({ widget, block: true }).range(
          state.doc.line(first).from,
          state.doc.line(last).to,
        ),
      );
    }
  }
  return Decoration.set(ranges);
}

const blocks = StateField.define<DecorationSet>({
  create: buildBlocks,
  update: (value, tr) =>
    tr.startState.field(notePreview) === tr.state.field(notePreview) ? value : buildBlocks(tr.state),
  provide: (field) => EditorView.decorations.from(field),
});

/* Everything else, for the lines on screen. */

type Marker = { from: number; to: number; kind: "quote" | "list" | "task" };

function lineDecoration(look: LineLook, isRaw: boolean, isNew: boolean, hanging: number, edges: string) {
  const { kind, level, gap, height, indent, quotes, quotesAt } = look;
  const classes = [`tb-note-${kind}`];
  if (kind === "heading") classes.push(level === 1 ? "tb-note-h1" : "tb-note-h2");
  if (isNew) classes.push("tb-note-new");
  if (quotes) classes.push("tb-note-quoted");
  const isCode = kind === "code" || kind === "fence";
  const styles: string[] = [];
  if (gap) styles.push(`border-top-width:${gap}px`);
  // The line under a heading and the fences of a code block open up to full rows for the cursor.
  const isOpen = isRaw && (kind === "underline" || kind === "fence");
  if (isOpen) classes.push("tb-note-open");
  if (height !== null && !isOpen) {
    styles.push(kind === "table" ? `line-height:${height}px` : `height:${height}px;line-height:${height}px`);
  }
  // A code block's background starts where its text does.
  if (indent) styles.push(`${isCode ? "margin" : "padding"}-left:${indent}px`);
  if (hanging) styles.push(`text-indent:${-hanging}px`);
  if (quotes) {
    styles.push(`--quotes:${quotes * QUOTE_INDENT}px`, `--quotes-at:${quotesAt - (isCode ? indent : 0)}px`);
  }
  if (isCode && edges.includes("tb-note-top")) styles.push(codeTop(gap));
  if (isCode && indent) styles.push(`--shift:${indent}px`);
  const attributes: Record<string, string> = {};
  if (styles.length) attributes.style = styles.join(";");
  if (kind === "heading" && !isRaw) {
    attributes.role = "heading";
    attributes["aria-level"] = String(level);
  }
  return Decoration.line({ class: classes.join(" ") + edges, attributes });
}

function buildLines(view: EditorView): DecorationSet {
  const { state } = view;
  const { doc } = state;
  const { tree, looks, raw, references, newLines, editing, mentionMatches, mentions } =
    state.field(notePreview);
  const ranges: Range<Decoration>[] = [];
  const replacedSpans: Array<{ from: number; to: number }> = [];
  const isRaw = (line: number) => raw !== null && line >= raw.first && line <= raw.last;

  /** Hides syntax, or shows it muted on a raw line. A plugin may not replace a line break. */
  const hide = (from: number, to: number) => {
    for (let at = from; at < to; ) {
      const line = doc.lineAt(at);
      const end = Math.min(to, line.to);
      if (end > at) {
        const rawLine = isRaw(line.number);
        ranges.push((rawLine ? SYNTAX : HIDDEN).range(at, end));
        if (!rawLine) replacedSpans.push({ from: at, to: end });
      }
      at = line.to + 1;
    }
  };
  const isDrawnAsBlock = (position: number) => {
    let found = false;
    state.field(blocks).between(position, position, () => {
      found = true;
    });
    return found;
  };
  const rawAt = (position: number) => isRaw(doc.lineAt(position).number);
  const isOneLine = (from: number, to: number) => to <= doc.lineAt(from).to;

  const markers = new Map<number, Marker[]>();
  const codeStarts = new Map<number, number>();
  const numbers = new Map<number, string>();

  /** A link to an uploaded file shows the file. Its line stays readable as text with the file below it. */
  const drawFile = ({ from, to }: SyntaxNodeRef, link: LinkParts, isPicture: boolean): boolean => {
    const id = fileIdOf(link.url);
    if (!id || !isOneLine(from, to)) return false;
    const line = doc.lineAt(from);
    const isAlone =
      /^[\s>]*(?:(?:[-+*]|\d{1,9}[.)])\s+)?(?:\[[ xX]\]\s+)?$/.test(line.text.slice(0, from - line.from)) &&
      !line.text.slice(to - line.from).trim();
    const name = plainOf(state.sliceDoc(link.from, link.to));
    const widget = fileWidget({ id, name, isPicture, isAlone });
    if (rawAt(from)) {
      ranges.push(SYNTAX.range(from, to), Decoration.widget({ widget, side: 1 }).range(line.to));
    } else {
      ranges.push(Decoration.replace({ widget }).range(from, to));
      replacedSpans.push({ from, to });
    }
    return true;
  };

  const enter = (node: SyntaxNodeRef): boolean => {
    const { name, from, to } = node;
    if (name === "Table") return false;
    if (name === "QuoteMark" || name === "ListMark" || name === "TaskMarker") {
      const kind = name === "QuoteMark" ? "quote" : name === "ListMark" ? "list" : "task";
      const line = doc.lineAt(from).number;
      markers.set(line, [...(markers.get(line) ?? []), { from, to, kind }]);
      return false;
    }
    if (name === "OrderedList") {
      // Markdown counts on from the first number, whatever the others say.
      let number: number | null = null;
      for (const item of node.node.getChildren("ListItem")) {
        const own = item.getChild("ListMark");
        if (!own) continue;
        const written = state.sliceDoc(own.from, own.to);
        number = number === null ? Number.parseInt(written, 10) : number + 1;
        numbers.set(own.from, `${number}${written.at(-1)}`);
      }
      return true;
    }
    if (name === "FencedCode" || name === "CodeBlock") {
      for (const [line, start] of codeStartsIn(state, node.node)) codeStarts.set(line, start);
      for (let child = node.node.firstChild; child; child = child.nextSibling) {
        if (child.name === "QuoteMark") {
          enter(child);
          continue;
        }
        if (name === "FencedCode" && child.name !== "CodeText") hide(child.from, child.to);
      }
      return false;
    }
    if (name === "HorizontalRule") {
      hide(from, to);
      return false;
    }
    if (name === "HeaderMark") {
      const line = doc.lineAt(from);
      const isOpening = !line.text.slice(0, from - line.from).trim() || node.node.prevSibling === null;
      const spaces = isOpening
        ? (/^[ \t]*/.exec(line.text.slice(to - line.from))?.[0].length ?? 0)
        : -(/[ \t]*$/.exec(line.text.slice(0, from - line.from))?.[0].length ?? 0);
      hide(Math.min(from, from + spaces), Math.max(to, to + spaces));
      return false;
    }
    const style = INLINE[name];
    if (style) {
      ranges.push(style.range(from, to));
      return true;
    }
    if (name === "InlineCode") {
      const marks = node.node.getChildren("CodeMark");
      const start = marks[0]?.to ?? from;
      const end = marks.length > 1 ? (marks.at(-1)?.from ?? to) : to;
      hide(from, start);
      if (end > start) ranges.push(CODE.range(start, end));
      hide(end, to);
      return false;
    }
    if (name === "EmphasisMark" || name === "StrikethroughMark") {
      hide(from, to);
      return false;
    }
    if (name === "Escape") {
      hide(from, from + 1);
      return false;
    }
    if (name === "Entity") {
      if (!rawAt(from)) {
        const widget = new TextWidget(decodeEntity(state.sliceDoc(from, to)));
        ranges.push(Decoration.replace({ widget }).range(from, to));
        replacedSpans.push({ from, to });
      }
      return false;
    }
    if (name === "HardBreak") {
      if (state.sliceDoc(from, from + 1) === "\\") hide(from, from + 1);
      return false;
    }
    if (name === "Image") {
      const image = readLink(state, node.node, references);
      if (!image) return false;
      if (drawFile(node, image, true)) return false;
      if (rawAt(from) || !isOneLine(from, to)) ranges.push(SYNTAX.range(from, to));
      else {
        const widget = new ImageWidget(image.url, state.sliceDoc(image.from, image.to));
        ranges.push(Decoration.replace({ widget }).range(from, to));
        replacedSpans.push({ from, to });
      }
      return false;
    }
    if (name === "Link" || name === "Autolink" || name === "URL") {
      const link = readLink(state, node.node, references);
      if (!link) return name === "Link";
      if (name === "Link" && !rawAt(from) && drawFile(node, link, false)) return false;
      hide(from, link.from);
      const url = safeLinkUrl(link.url);
      if (url && link.to > link.from) {
        const style = rawAt(from)
          ? RAW_LINK
          : Decoration.mark({ tagName: "a", class: "tb-note-link", attributes: linkAttributes(url) });
        ranges.push(style.range(link.from, link.to));
      }
      hide(link.to, to);
      if (name === "Link") {
        for (let child = node.node.firstChild; child; child = child.nextSibling) {
          if (child.from >= link.from && child.to <= link.to) child.cursor().iterate(enter);
        }
      }
      return false;
    }
    return true;
  };

  /** The marks in front of a line's text. Raw, each keeps the room its rendered form takes. */
  const drawPrefix = (number: number, look: LineLook): number => {
    const line = doc.line(number);
    const own = (markers.get(number) ?? []).sort((a, b) => a.from - b.from);
    if (look.kind === "code" || look.kind === "fence") {
      let start = codeStarts.get(number);
      // Lines indented by hand: Markdown takes four columns off each.
      start ??= line.from + (own.length ? line.length : 0);
      if (!isRaw(number) && start > line.from) hide(line.from, Math.min(start, line.to));
      return 0;
    }
    const lists = own.filter(({ kind }) => kind === "list").length;
    const quotes = own.filter(({ kind }) => kind === "quote").length;
    const rest = look.indent - lists * LIST_INDENT - quotes * QUOTE_INDENT;
    let hanging = 0;
    let hasSpaceBox = false;
    let at = line.from;
    const skipSpace = (from: number) =>
      from + (/^[ \t]*/.exec(line.text.slice(from - line.from))?.[0].length ?? 0);
    const drawSpace = (to: number) => {
      if (to <= at) return;
      if (!isRaw(number)) hide(at, to);
      else if (rest > 0 && !hasSpaceBox) {
        hasSpaceBox = true;
        const attributes = { style: `width:${rest}px` };
        ranges.push(Decoration.mark({ class: "tb-note-space-box", attributes }).range(at, to));
        hanging += rest;
      }
      at = to;
    };
    for (let index = 0; index < own.length; index += 1) {
      const marker = own[index];
      if (!marker || marker.from < at) continue;
      drawSpace(marker.from);
      let end = Math.min(marker.to + 1, line.to);
      const next = own[index + 1];
      if (marker.kind === "list") {
        const counted = numbers.get(marker.from) ?? null;
        hanging += LIST_INDENT;
        if (isRaw(number)) ranges.push((counted === null ? LIST_BOX : NUMBER_BOX).range(marker.from, end));
        else if (next?.kind === "task") {
          end = Math.min(next.to + 1, line.to);
          const checked = state.sliceDoc(next.from + 1, next.from + 2) !== " ";
          const widget = new CheckboxWidget(checked, editing, line.text.slice(end - line.from).trim());
          ranges.push(Decoration.replace({ widget }).range(marker.from, end));
          index += 1;
        } else {
          const widget = counted === null ? BULLET : new ListMarkWidget(counted);
          ranges.push(Decoration.replace({ widget }).range(marker.from, end));
        }
      } else if (marker.kind === "quote") {
        if (isRaw(number)) {
          ranges.push(QUOTE_BOX.range(marker.from, end));
          hanging += QUOTE_INDENT;
        } else hide(marker.from, end);
      } else hide(marker.from, end);
      at = end;
    }
    if (look.kind !== "table") drawSpace(skipSpace(at));
    return hanging;
  };

  const { from, to } = view.viewport;
  tree.iterate({ from, to, enter });
  for (let number = doc.lineAt(from).number; number <= doc.lineAt(to).number; number += 1) {
    const look = looks[number - 1];
    const line = doc.line(number);
    if (!look || (look.block && isDrawnAsBlock(line.from))) continue;
    const hanging = drawPrefix(number, look);
    const isNew = newLines.has(number);
    let edges = "";
    if (look.block && (look.kind === "code" || look.kind === "fence")) {
      if (number === look.block.first) edges += " tb-note-top";
      if (number === look.block.last) edges += " tb-note-bottom";
    }
    ranges.push(lineDecoration(look, isRaw(number), isNew, hanging, edges).range(line.from));
  }
  if (mentionMatches.length > 0) {
    for (const match of mentionMatches) {
      if (match.end < from || match.start > to) continue;
      if (match.end > doc.length) continue;
      const line = doc.lineAt(match.start);
      if (isDrawnAsBlock(match.start)) continue;
      if (isRaw(line.number)) {
        ranges.push(RAW_MENTION.range(match.start, match.end));
        continue;
      }
      if (mentions.size === 0) continue;
      const resolved = mentions.get(match.text.toUpperCase()) ?? mentions.get(match.identifier.toUpperCase());
      if (!resolved) continue;
      const overlaps = replacedSpans.some((span) => span.from < match.end && span.to > match.start);
      if (overlaps) continue;
      ranges.push(Decoration.replace({ widget: new MentionWidget(resolved) }).range(match.start, match.end));
    }
  }
  return Decoration.set(ranges, true);
}

const lines = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildLines(view);
    }
    update({ view, startState, state, viewportChanged }: ViewUpdate) {
      if (viewportChanged || startState.field(notePreview) !== state.field(notePreview)) {
        this.decorations = buildLines(view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/* Offscreen lines are estimated by the editor from a single line height, so every line carries its own
 * estimate. Only the viewport is drawn; this just keeps the height map and scrollbar steady. */

const heightWidgets = new Map<number, WidgetType>();

class HeightWidget extends WidgetType {
  constructor(readonly height: number) {
    super();
  }
  eq(other: HeightWidget) {
    return other.height === this.height;
  }
  get estimatedHeight() {
    return this.height;
  }
  toDOM() {
    const span = document.createElement("span");
    span.style.display = "none";
    return span;
  }
  ignoreEvent() {
    return true;
  }
}

const heightWidget = (height: number) => {
  const key = Math.round(height * 10) / 10;
  let widget = heightWidgets.get(key);
  if (!widget) {
    widget = new HeightWidget(key);
    heightWidgets.set(key, widget);
  }
  return widget;
};

function buildHeights(state: EditorState): DecorationSet {
  const { looks } = state.field(notePreview);
  const ranges: Range<Decoration>[] = [];
  for (let number = 1; number <= looks.length; number += 1) {
    const look = looks[number - 1];
    if (!look) continue;
    const lineHeight =
      look.kind === "heading"
        ? look.level === 1
          ? 24
          : 22
        : look.kind === "code" || look.kind === "fence"
          ? 20
          : 22;
    const height = Math.max(5, look.gap + (look.height ?? lineHeight));
    ranges.push(
      Decoration.widget({ widget: heightWidget(height), side: -1 }).range(state.doc.line(number).from),
    );
  }
  return Decoration.set(ranges);
}

const heights = StateField.define<DecorationSet>({
  create: buildHeights,
  update: (value, tr) =>
    tr.startState.field(notePreview).looks === tr.state.field(notePreview).looks
      ? value
      : buildHeights(tr.state),
  provide: (field) => EditorView.decorations.from(field),
});

export const livePreview: Extension = [
  notePreview,
  blocks,
  heights,
  lines,
  EditorView.editable.compute([notePreview], (state) => state.field(notePreview).editing),
];
