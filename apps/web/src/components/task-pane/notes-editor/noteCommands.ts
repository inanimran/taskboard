import { insertNewlineKeepIndent, isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  type ChangeSpec,
  EditorSelection,
  type EditorState,
  type StateCommand,
  type TransactionSpec,
} from "@codemirror/state";
import type { Command, EditorView, KeyBinding } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { notePreview } from "./noteState";

type ListLine = {
  /** Quote marks in front of the list. */
  quote: string;
  indent: string;
  bullet: string;
  space: string;
  checkbox: string;
  text: string;
};

const LIST_LINE_REST = /^([ \t]*)([-+*]|\d{1,9}[.)])([ \t]+|$)(\[[ xX]\](?:[ \t]+|$))?(.*)$/;

/** Reads a list line in one pass, including any quotes in front of it. */
export const parseListLine = (line: string): ListLine | null => {
  let quoteEnd = 0;
  for (;;) {
    let cursor = quoteEnd;
    while (line[cursor] === " " || line[cursor] === "\t") cursor += 1;
    if (line[cursor] !== ">") break;
    cursor += 1;
    if (line[cursor] === " " || line[cursor] === "\t") cursor += 1;
    quoteEnd = cursor;
  }
  const found = LIST_LINE_REST.exec(line.slice(quoteEnd));
  if (!found) return null;
  const quote = line.slice(0, quoteEnd);
  const [, indent = "", bullet = "", space = "", checkbox = "", text = ""] = found;
  return { quote, indent, bullet, space, checkbox, text };
};

const nextBullet = (bullet: string, by = 1) =>
  /^\d/.test(bullet) ? `${Number.parseInt(bullet, 10) + by}${bullet.at(-1)}` : bullet;

function isInCode(state: EditorState, line: number): boolean {
  const kind = state.field(notePreview).looks[line - 1]?.kind;
  return kind === "code" || kind === "fence";
}

const widthOf = (text: string) => text.replaceAll("\t", "    ").length;
/** Where the text of a list item starts, which is how far its children are set in. */
const contentWidth = ({ indent, bullet }: ListLine) => widthOf(indent) + bullet.length + 1;

/** The list item above that `line` would belong to with an indent of at most `width`. */
function itemAbove(state: EditorState, line: number, quote: string, width: number): ListLine | null {
  for (let number = line - 1; number > 0; number -= 1) {
    const { text } = state.doc.line(number);
    const item = isInCode(state, number) ? null : parseListLine(text);
    if (item && item.quote.trim() === quote.trim()) {
      if (widthOf(item.indent) <= width) return item;
    } else if (!item && text.trim() && !/^[\s>]/.test(text)) return null;
  }
  return null;
}

/** Enter goes on with a list or quote, and ends it when the item is empty. */
export const continueMarkup: StateCommand = ({ state, dispatch }) => {
  const { main } = state.selection;
  const line = state.doc.lineAt(main.from);
  if (main.to > line.to || isInCode(state, line.number)) return insertNewlineKeepIndent({ state, dispatch });
  const apply = (from: number, to: number, insert: string) => {
    dispatch(
      state.update({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
        scrollIntoView: true,
        userEvent: "input",
      }),
    );
    return true;
  };

  const item = parseListLine(line.text);
  if (item?.space || item?.text === "") {
    const { quote, indent, bullet, space, checkbox, text } = item;
    const start = line.from + quote.length + indent.length + bullet.length + space.length + checkbox.length;
    if (main.from < start && text) return insertNewlineKeepIndent({ state, dispatch });
    if (!text.trim() && main.empty) {
      const parent = indent ? itemAbove(state, line.number, quote, widthOf(indent) - 1) : null;
      if (parent) {
        const box = checkbox && "[ ] ";
        return apply(line.from, line.to, `${quote}${parent.indent}${nextBullet(parent.bullet)} ${box}`);
      }
      // Text right below an item would still belong to it, so a blank line comes in between.
      const above = line.number > 1 ? state.doc.line(line.number - 1).text : "";
      return apply(line.from, line.to, above.replace(/^[\s>]*/, "") ? `${quote}\n${quote}` : quote);
    }
    const box = checkbox && "[ ] ";
    return apply(main.from, main.to, `\n${quote}${indent}${nextBullet(bullet)}${space || " "}${box}`);
  }

  const quote = /^(?:[ \t]{0,3}>[ \t]?)+/.exec(line.text)?.[0];
  if (quote && main.from >= line.from + quote.length) {
    if (line.text.length > quote.length) return apply(main.from, main.to, `\n${quote}`);
    return apply(line.from, line.to, line.number > 1 ? "\n" : "");
  }
  return insertNewlineKeepIndent({ state, dispatch });
};

const inItems = (state: EditorState): Array<{ number: number; item: ListLine }> => {
  const { main } = state.selection;
  const found: Array<{ number: number; item: ListLine }> = [];
  const last = state.doc.lineAt(main.to).number;
  for (let number = state.doc.lineAt(main.from).number; number <= last; number += 1) {
    const item = isInCode(state, number) ? null : parseListLine(state.doc.line(number).text);
    if (item) found.push({ number, item });
  }
  return found;
};

/** The last line that belongs to the item on `number`, with everything nested in it. */
function endOfItem(state: EditorState, number: number, item: ListLine): number {
  const width = widthOf(item.indent);
  let last = number;
  for (let next = number + 1; next <= state.doc.lines; next += 1) {
    const text = state.doc.line(next).text.slice(item.quote.length);
    if (!text.trim()) continue;
    if (widthOf(/^[ \t]*/.exec(text)?.[0] ?? "") <= width) break;
    last = next;
  }
  return last;
}

export function shiftItems(outwards: boolean): StateCommand {
  return ({ state, dispatch }) => {
    const items = inItems(state);
    const [firstItem] = items;
    if (!firstItem) return false;
    const { number: first, item } = firstItem;
    const width = widthOf(item.indent);
    // Under the item above, or beside the item it is in.
    const target = itemAbove(state, first, item.quote, outwards ? width - 1 : width);
    const wanted = outwards ? widthOf(target?.indent ?? "") : target ? contentWidth(target) : width;
    const by = wanted - width;
    // Nowhere to go: leave Tab and Shift+Tab to the browser.
    if (outwards ? by >= 0 : by <= 0) return false;

    const lastItem = items.at(-1) ?? firstItem;
    const last = endOfItem(state, lastItem.number, lastItem.item);
    const changes: ChangeSpec[] = [];
    for (let number = first; number <= last; number += 1) {
      const line = state.doc.line(number);
      const from = line.from + item.quote.length;
      const space = /^[ \t]*/.exec(line.text.slice(item.quote.length))?.[0] ?? "";
      if (!line.text.slice(item.quote.length).trim()) continue;
      if (by > 0) changes.push({ from, insert: " ".repeat(by) });
      else {
        let cut = 0;
        while (cut < space.length && widthOf(space.slice(0, cut)) < -by) cut += 1;
        // A tab can overshoot; the rest becomes spaces so the line lands on the level wanted.
        const pad = widthOf(space.slice(0, cut)) + by;
        changes.push(pad > 0 ? { from, to: from + cut, insert: " ".repeat(pad) } : { from, to: from + cut });
      }
    }
    if (/^\d/.test(item.bullet)) {
      // A nested list has to start at 1: any other number would continue the text above it.
      let bullet = `1${item.bullet.at(-1)}`;
      if (outwards && target) bullet = nextBullet(target.bullet);
      else {
        const sibling = itemAbove(state, first, item.quote, wanted);
        if (sibling && widthOf(sibling.indent) === wanted && /^\d/.test(sibling.bullet)) {
          bullet = nextBullet(sibling.bullet);
        }
      }
      const from = state.doc.line(first).from + item.quote.length + item.indent.length;
      if (bullet !== item.bullet) changes.push({ from, to: from + item.bullet.length, insert: bullet });
    }
    const set = state.changes(changes);
    const { main } = state.selection;
    dispatch(
      state.update({
        changes: set,
        selection: EditorSelection.range(set.mapPos(main.anchor, 1), set.mapPos(main.head, 1)),
        scrollIntoView: true,
        userEvent: "input.indent",
      }),
    );
    return true;
  };
}

function enclosing(state: EditorState, name: string): SyntaxNode | null {
  const { from, to } = state.selection.main;
  for (const side of [-1, 1] as const) {
    for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(from, side); node; node = node.parent) {
      if (node.name === name && node.from <= from && node.to >= to) return node;
    }
  }
  return null;
}

/** Puts `mark` around the selection or the word at the cursor, or takes it away again. */
export function toggleMark(mark: "**" | "*"): StateCommand {
  return ({ state, dispatch }) => {
    const { main } = state.selection;
    const send = (spec: TransactionSpec): true => {
      dispatch(
        state.update(spec, {
          userEvent: "input",
          scrollIntoView: true,
          annotations: isolateHistory.of("full"),
        }),
      );
      return true;
    };
    if (isInCode(state, state.doc.lineAt(main.from).number)) return true;
    const styled = enclosing(state, mark === "**" ? "StrongEmphasis" : "Emphasis");
    if (styled) {
      const marks = styled.getChildren("EmphasisMark");
      const ends = [marks[0], marks.at(-1)].filter((node) => node !== undefined && node !== null);
      return send({ changes: ends.map(({ from, to }) => ({ from, to })) });
    }
    const size = mark.length;
    if (main.empty) {
      const word = state.wordAt(main.head);
      if (word) {
        return send({
          changes: [
            { from: word.from, insert: mark },
            { from: word.to, insert: mark },
          ],
          selection: { anchor: main.head + size },
        });
      }
      const around = state.sliceDoc(Math.max(0, main.head - size), main.head + size);
      if (around === mark + mark) return send({ changes: { from: main.head - size, to: main.head + size } });
      return send({
        changes: { from: main.head, insert: mark + mark },
        selection: { anchor: main.head + size },
      });
    }
    // Emphasis ends with its paragraph, and can't start or end with a space.
    const changes: ChangeSpec[] = [];
    const last = state.doc.lineAt(main.to).number;
    for (let number = state.doc.lineAt(main.from).number; number <= last; number += 1) {
      const line = state.doc.line(number);
      const item = parseListLine(line.text);
      const prefix = item
        ? line.text.length - item.text.length
        : (/^(?:[ \t]*>)*[ \t]*(?:#{1,6}[ \t]+)?/.exec(line.text)?.[0].length ?? 0);
      const start = Math.max(main.from, line.from + prefix);
      const text = state.sliceDoc(start, Math.max(start, Math.min(main.to, line.to)));
      if (!text.trim() || isInCode(state, number)) continue;
      const from = start + text.length - text.trimStart().length;
      changes.push({ from, insert: mark }, { from: from + text.trim().length, insert: mark });
    }
    if (!changes.length) return true;
    const set = state.changes(changes);
    const isForward = main.head >= main.anchor;
    const from = set.mapPos(main.from, 1);
    const to = set.mapPos(main.to, -1);
    return send({
      changes: set,
      selection: EditorSelection.range(isForward ? from : to, isForward ? to : from),
    });
  };
}

/** Makes the selection a link. Without a selection the key is the palette's. */
export const insertLink: StateCommand = ({ state, dispatch }) => {
  const { main } = state.selection;
  if (main.empty) return false;
  const text = state.sliceDoc(main.from, main.to);
  if (/\n[ \t]*\n/.test(text) || isInCode(state, state.doc.lineAt(main.from).number)) return true;
  const isUrl = /^(?:https?:\/\/|mailto:)\S+$/.test(text);
  const insert = isUrl ? `[](${text})` : `[${text}]()`;
  dispatch(
    state.update({
      changes: { from: main.from, to: main.to, insert },
      selection: { anchor: main.from + (isUrl ? 1 : insert.length - 1) },
      scrollIntoView: true,
      userEvent: "input",
      annotations: isolateHistory.of("full"),
    }),
  );
  return true;
};

/**
 * Up and down by lines on screen, without stepping over what is hardly there or drawn as something else:
 * blank lines, rules, fences and tables.
 */
function moveByLine(forward: boolean, extend: boolean): Command {
  return (view: EditorView) => {
    const { state } = view;
    const { main } = state.selection;
    if (!main.empty && !extend) return false;
    let next = view.moveVertically(main, forward);
    const here = state.doc.lineAt(main.head);
    const there = state.doc.lineAt(next.head);
    const neighbour = here.number + (forward ? 1 : -1);
    const isStuck = there.number === here.number && next.head === main.head;
    const isPast = forward ? there.number > neighbour : there.number < neighbour;
    if ((isStuck || isPast) && neighbour >= 1 && neighbour <= state.doc.lines) {
      const line = state.doc.line(neighbour);
      const column = Math.min(line.length, main.head - here.from);
      next = EditorSelection.cursor(line.from + column, undefined, undefined, next.goalColumn);
    }
    const selection = extend ? EditorSelection.range(main.anchor, next.head, next.goalColumn) : next;
    if (selection.eq(main)) return false;
    view.dispatch({ selection, scrollIntoView: true, userEvent: "select" });
    return true;
  };
}

export const noteKeymap: readonly KeyBinding[] = [
  { key: "Enter", run: continueMarkup, shift: insertNewlineKeepIndent },
  { key: "Tab", run: shiftItems(false), shift: shiftItems(true) },
  { key: "Mod-b", run: toggleMark("**"), preventDefault: true },
  { key: "Mod-i", run: toggleMark("*"), preventDefault: true },
  { key: "Mod-k", run: insertLink },
  { key: "ArrowUp", run: moveByLine(false, false), shift: moveByLine(false, true) },
  { key: "ArrowDown", run: moveByLine(true, false), shift: moveByLine(true, true) },
];
