import type { Text } from "@codemirror/state";
import type { SyntaxNode, Tree } from "@lezer/common";
import { FILE_PATH } from "@taskboard/core/browser";

/** How far lists and quotes set their text in. */
export const LIST_INDENT = 20;
export const QUOTE_INDENT = 14;

const GAP = 12;
const GAP_IN_LIST = 4;
const GAP_ABOVE_HEADING = 16;
const GAP_BELOW_HEADING = 4;
/** Half of the space above and below a rule belongs to its own line, so its `---` has a place to appear. */
const RULE_HEIGHT = 17;
const RULE_MARGIN = 8;
/** A code block's padding: its fences while they are hidden. */
const FENCE_HEIGHT = 8;
const LINE_HEIGHT = 22;
const TABLE_ROW_HEIGHT = 31;
const TABLE_SOURCE_LINE_HEIGHT = 20;

/** How one line of the notes looks. Heights are in pixels. */
export type LineLook = {
  kind: "text" | "blank" | "heading" | "underline" | "code" | "fence" | "rule" | "table" | "reference";
  level: number;
  /** The space above the line. */
  gap: number;
  /** The line's own height, where it isn't that of its text. */
  height: number | null;
  /** How far the text is set in by the lists and quotes it is in. */
  indent: number;
  quotes: number;
  /** Where the first quote's bar stands. */
  quotesAt: number;
  /** The code block or table the line is part of, as its first and last line. */
  block: { first: number; last: number } | null;
};

type Inset = Pick<LineLook, "indent" | "quotes" | "quotesAt">;

const FILE_LINE =
  /^[\s>]*(?:(?:[-+*]|\d{1,9}[.)])\s+)?(?:\[[ xX]\]\s+)?!?\[(?:\\.|[^\]\\])*\]\([^()\s]+\)\s*$/;

const TEXT: LineLook = {
  kind: "text",
  level: 0,
  gap: 0,
  height: null,
  indent: 0,
  quotes: 0,
  quotesAt: 0,
  block: null,
};

const isList = (name: string) => name === "BulletList" || name === "OrderedList";
const isHeading = (name: string) => name.startsWith("ATXHeading") || name.startsWith("SetextHeading");
const isBoxed = (name: string) =>
  name === "FencedCode" || name === "CodeBlock" || name === "Table" || name === "Blockquote";
const isMark = (name: string) => name.endsWith("Mark") || name === "TaskMarker";

function blocksIn(parent: SyntaxNode): SyntaxNode[] {
  const blocks: SyntaxNode[] = [];
  for (let node = parent.firstChild; node; node = node.nextSibling) {
    if (!isMark(node.name)) blocks.push(node);
  }
  return blocks;
}

function gapBetween(above: string, below: string, inList: boolean, hasBlank: boolean): number {
  const besideRule = above === "HorizontalRule" || below === "HorizontalRule";
  let gap = GAP;
  if (isHeading(above)) gap = GAP_BELOW_HEADING;
  else if (isHeading(below) || besideRule) gap = GAP_ABOVE_HEADING;
  else if (inList && !isBoxed(above) && !isBoxed(below)) gap = hasBlank ? GAP_IN_LIST : 0;
  // The line under a heading underlined with `===` already is that space.
  if (above.startsWith("SetextHeading")) gap -= GAP_BELOW_HEADING;
  return Math.max(0, besideRule ? gap - RULE_MARGIN : gap);
}

/**
 * How every line looks, in order. The space between two blocks is always the same: their blank lines share
 * it. `open` is the number of a blank line being written on, which gets the room of a paragraph.
 */
export function layoutNotes(doc: Text, tree: Tree, editing: boolean, open: number | null): LineLook[] {
  const looks: LineLook[] = Array.from({ length: doc.lines }, () => TEXT);
  const lineOf = (position: number) => doc.lineAt(Math.min(position, doc.length)).number;
  const change = (line: number, look: Partial<LineLook>) => {
    looks[line - 1] = { ...(looks[line - 1] ?? TEXT), ...look };
  };

  const lastLine = (node: SyntaxNode): number => {
    // A list can end with marks of the quote around it, which belong to the space below.
    const last = isList(node.name) || node.name === "ListItem" ? blocksIn(node).at(-1) : undefined;
    if (last) return lastLine(last);
    const line = doc.lineAt(node.to);
    return line.from === node.to && node.to > node.from ? line.number - 1 : line.number;
  };

  /** Whether a line holds nothing but a file, which is as much a block as a paragraph is. */
  const isFile = (line: number) => {
    const { text } = doc.line(line);
    return text.includes(FILE_PATH) && FILE_LINE.test(text);
  };

  /** Shares `gap` out over the blank lines between two others. Without any, the lower one gets it. */
  const separate = (above: number, below: number, gap: number) => {
    const blanks = below - above - 1;
    if (blanks <= 0) {
      if (below > above) change(below, { gap });
      return;
    }
    for (let line = above + 1; line < below; line += 1) {
      change(line, { kind: "blank", height: gap / blanks });
    }
  };

  /** Like `separate`, where a line being written on counts as a paragraph of its own. */
  const separateBlocks = (
    above: { line: number; name: string },
    below: { line: number; name: string },
    inList: boolean,
  ) => {
    const gap = (upper: typeof above, lower: typeof above) =>
      gapBetween(
        upper.name,
        lower.name,
        inList && !isFile(upper.line) && !isFile(lower.line),
        lower.line - upper.line > 1,
      );
    if (open === null || open <= above.line || open >= below.line) {
      separate(above.line, below.line, gap(above, below));
      return;
    }
    const own = { line: open, name: "Paragraph" };
    change(open, { kind: "blank", height: LINE_HEIGHT });
    // Without a blank line between them, its text will continue the paragraph above.
    separate(above.line, open, open - above.line > 1 ? gap(above, own) : 0);
    separate(open, below.line, below.line - open > 1 || below.name !== "Paragraph" ? gap(own, below) : 0);
  };

  const dress = (node: SyntaxNode, first: number, last: number, inset: Inset) => {
    const { name } = node;
    if (isHeading(name)) {
      const level = Number(name.at(-1));
      const isUnderlined = name.startsWith("SetextHeading") && last > first;
      for (let line = first; line <= (isUnderlined ? last - 1 : last); line += 1) {
        change(line, { kind: "heading", level });
      }
      if (isUnderlined) change(last, { kind: "underline", height: GAP_BELOW_HEADING });
    } else if (name === "FencedCode" || name === "CodeBlock") {
      const block = { first, last };
      for (let line = first; line <= last; line += 1) change(line, { kind: "code", block });
      if (name === "CodeBlock") return;
      change(first, { kind: "fence", height: FENCE_HEIGHT });
      const marks = node.getChildren("CodeMark");
      const closing = marks.length > 1 ? marks.at(-1) : undefined;
      if (closing && lineOf(closing.from) > first) {
        change(lineOf(closing.from), { kind: "fence", height: FENCE_HEIGHT });
      }
    } else if (name === "Table") {
      const block = { first, last };
      const lines = last - first + 1;
      // The source has one line more than the table has rows. Together they are as high.
      const height = Math.max(TABLE_SOURCE_LINE_HEIGHT, (TABLE_ROW_HEIGHT * (lines - 1) + 1) / lines);
      for (let line = first; line <= last; line += 1) change(line, { kind: "table", block, height });
    } else if (name === "HorizontalRule") {
      change(first, { kind: "rule", height: RULE_HEIGHT });
    } else if (name === "LinkReference") {
      for (let line = first; line <= last; line += 1) change(line, { kind: "reference" });
    } else if (name === "Paragraph") {
      for (let line = first + 1; line <= last; line += 1) {
        if (isFile(line) || isFile(line - 1)) change(line, { gap: GAP });
      }
    } else if (name === "Blockquote" || name === "ListItem") {
      const inner: Inset =
        name === "ListItem"
          ? { ...inset, indent: inset.indent + LIST_INDENT }
          : {
              indent: inset.indent + QUOTE_INDENT,
              quotes: inset.quotes + 1,
              quotesAt: inset.quotes === 0 ? inset.indent : inset.quotesAt,
            };
      for (let line = first; line <= last; line += 1) change(line, inner);
      arrange(node, inner, name === "ListItem");
    } else if (isList(name)) {
      arrange(node, inset, true);
    }
  };

  const arrange = (parent: SyntaxNode, inset: Inset, inList: boolean) => {
    let above: { line: number; name: string } | null = null;
    for (const node of blocksIn(parent)) {
      const first = lineOf(node.from);
      const last = Math.max(first, lastLine(node));
      dress(node, first, last, inset);
      if (above) {
        const name = node.name === "ListItem" ? "Paragraph" : node.name;
        separateBlocks(above, { line: first, name }, inList);
      }
      // What a list item ends with decides about the space below it.
      const end = node.name === "ListItem" ? (blocksIn(node).at(-1)?.name ?? "Paragraph") : node.name;
      above = { line: last, name: end };
    }
  };

  const blocks = blocksIn(tree.topNode);
  arrange(tree.topNode, { indent: 0, quotes: 0, quotesAt: 0 }, false);

  // Blank lines around everything only matter to who is writing on them.
  const firstLine = blocks[0] ? lineOf(blocks[0].from) : doc.lines + 1;
  const last = blocks.at(-1);
  const endLine = last ? Math.max(lineOf(last.from), lastLine(last)) : doc.lines;
  for (let line = 1; line < firstLine; line += 1) {
    change(line, { kind: "blank", height: editing ? LINE_HEIGHT : 0 });
  }
  const writing = open !== null && open > endLine ? open : doc.lines;
  for (let line = endLine + 1; line <= doc.lines; line += 1) {
    change(line, { kind: "blank", height: editing ? LINE_HEIGHT : 0 });
  }
  if (editing && last && writing > endLine + 1) {
    separate(endLine, writing, gapBetween(last.name, "Paragraph", false, true));
  }
  return looks;
}

/**
 * The lines shown as they are written while the cursor is on `line`: that line, or the whole of a code
 * block or table. Everything else stays rendered.
 */
export function rawLines(looks: readonly LineLook[], line: number): { first: number; last: number } {
  return looks[line - 1]?.block ?? { first: line, last: line };
}
