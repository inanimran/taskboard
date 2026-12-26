import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import {
  type EditorState,
  StateEffect,
  StateField,
  type Transaction,
  type TransactionSpec,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { Tree } from "@lezer/common";
import { findMentions, type MentionMatch } from "@taskboard/core/browser";
import { type LineLook, layoutNotes, rawLines } from "./noteLayout";
import { type References, readReferences, sameReferences } from "./noteLinks";

export type ResolvedNoteMention = {
  id: string;
  identifier: string;
  title: string | null;
  status: "open" | "done";
  deleted: boolean;
  stageIndex: number;
  stageCount: number;
  stageColor: string | null;
  stageEmpty: boolean;
};

/** Starts and ends editing. While reading, the notes are a plain page: no line is raw, nothing can be typed. */
export const setEditing = StateEffect.define<boolean>();
/** While a mouse button is down the raw line stays, so no text moves under the pointer. */
export const holdRaw = StateEffect.define<boolean>();
/** The lines agents wrote since the last visit, as line numbers of the document. */
export const setNewLines = StateEffect.define<ReadonlySet<number>>();
/** Resolved mention targets (keyed by uppercase written text and canonical identifier). */
export const setNoteMentions = StateEffect.define<ReadonlyMap<string, ResolvedNoteMention>>();

type NotePreview = {
  tree: Tree;
  editing: boolean;
  held: boolean;
  /** Start of a blank line being written on. */
  open: number | null;
  looks: readonly LineLook[];
  raw: { first: number; last: number } | null;
  references: References;
  newLines: ReadonlySet<number>;
  mentionMatches: readonly MentionMatch[];
  mentions: ReadonlyMap<string, ResolvedNoteMention>;
};

const NO_LINES: ReadonlySet<number> = new Set();
const NO_MENTIONS: ReadonlyMap<string, ResolvedNoteMention> = new Map();

/** Keeps marked line numbers on the same lines as the text moves around them. */
function moveNewLines(tr: Transaction, lines: ReadonlySet<number>) {
  if (!tr.docChanged || lines.size === 0) return lines;
  const moved = new Set<number>();
  for (const number of lines) {
    if (number > tr.startState.doc.lines) continue;
    const line = tr.startState.doc.line(number);
    const position = tr.changes.mapPos(line.from, -1);
    const next = tr.state.doc.lineAt(Math.min(position, tr.state.doc.length)).number;
    moved.add(next);
  }
  return moved;
}

/** The whole document's tree when it parses in time, so offscreen lines get their real heights. */
function noteTree(state: EditorState) {
  return ensureSyntaxTree(state, state.doc.length, 25) ?? syntaxTree(state);
}

function openLine(before: NotePreview, tr: Transaction, editing: boolean): number | null {
  if (!editing) return null;
  const { main } = tr.newSelection;
  const line = tr.newDoc.lineAt(main.head);
  if (!main.empty || line.text.trim()) return null;
  const isTyped = tr.docChanged && ["input", "delete", "undo", "redo"].some((event) => tr.isUserEvent(event));
  if (isTyped) return line.from;
  return before.open !== null && tr.changes.mapPos(before.open) === line.from ? line.from : null;
}

export const notePreview = StateField.define<NotePreview>({
  create(state) {
    const tree = noteTree(state);
    return {
      tree,
      editing: false,
      held: false,
      open: null,
      looks: layoutNotes(state.doc, tree, false, null),
      raw: null,
      references: readReferences(state, tree),
      newLines: NO_LINES,
      mentionMatches: findMentions(state.doc.toString()),
      mentions: NO_MENTIONS,
    };
  },
  update(value, tr) {
    let { editing, held, newLines, mentions } = value;
    let newLinesSet = false;
    for (const effect of tr.effects) {
      if (effect.is(setEditing)) editing = effect.value;
      else if (effect.is(holdRaw)) held = effect.value;
      else if (effect.is(setNewLines)) {
        newLines = effect.value;
        newLinesSet = true;
      } else if (effect.is(setNoteMentions)) {
        mentions = effect.value;
      }
    }
    if (!newLinesSet && tr.docChanged) newLines = moveNewLines(tr, newLines);
    const { state } = tr;
    const tree = noteTree(state);
    const isParsed = tr.docChanged || tree !== value.tree;
    const mentionMatches = tr.docChanged ? findMentions(state.doc.toString()) : value.mentionMatches;
    // A press in the notes leaves everything where it is until the button is up.
    const isFrozen = held && editing && value.editing && !tr.docChanged;
    const open = isFrozen ? value.open : openLine(value, tr, editing);
    const looks =
      isParsed || editing !== value.editing || open !== value.open
        ? layoutNotes(state.doc, tree, editing, open === null ? null : state.doc.lineAt(open).number)
        : value.looks;
    const cursorLine = state.doc.lineAt(state.selection.main.head).number;
    let raw = editing ? rawLines(looks, cursorLine) : null;
    if (isFrozen || (raw && value.raw && raw.first === value.raw.first && raw.last === value.raw.last)) {
      raw = value.raw;
    }
    let { references } = value;
    if (isParsed) {
      const found = readReferences(state, tree);
      if (!sameReferences(found, references)) references = found;
    }
    if (
      !isParsed &&
      looks === value.looks &&
      raw === value.raw &&
      editing === value.editing &&
      held === value.held &&
      newLines === value.newLines &&
      mentions === value.mentions
    ) {
      return value;
    }
    return { tree, editing, held, open, looks, raw, references, newLines, mentionMatches, mentions };
  },
});

export const isEditing = (state: EditorState) => state.field(notePreview).editing;

/** The change that ticks or clears the checkbox of the list item whose mark starts at `position`. */
export function checkboxChange(state: EditorState, position: number): TransactionSpec | null {
  const line = state.doc.lineAt(position);
  const box = /^(?:[-+*]|\d{1,9}[.)])[ \t]+\[([ xX])\]/.exec(line.text.slice(position - line.from));
  if (!box) return null;
  const at = position + box[0].length - 2;
  return {
    changes: { from: at, to: at + 1, insert: box[1] === " " ? "x" : " " },
    userEvent: "input.checkbox",
    annotations: isolateHistory.of("full"),
  };
}

export function toggleCheckbox(view: EditorView, position: number): void {
  const change = checkboxChange(view.state, position);
  if (change) view.dispatch(change);
}
