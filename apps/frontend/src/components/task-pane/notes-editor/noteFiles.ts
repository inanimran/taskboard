import { isolateHistory } from "@codemirror/commands";
import {
  type EditorState,
  Facet,
  type Range,
  StateEffect,
  StateField,
  type TransactionSpec,
} from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, WidgetType } from "@codemirror/view";
import { type Anchor, findAnchor, hasLink, linkInsertion } from "../../../lib/linkPlace";
import { isEditing, notePreview } from "./noteState";

/**
 * Files in the notes: pictures and cards in place of their links, and uploads that are under way. The editor
 * only makes the room for them; what is in it is drawn by React, the same as in comments.
 */
export type NoteFile =
  | { kind: "file"; id: string; name: string; isPicture: boolean; isAlone: boolean }
  | { kind: "upload"; id: string };

export type Slot = { key: number; element: HTMLElement; file: NoteFile };

/** The places in one editor that wait to be filled. */
export class SlotHost {
  private slots: readonly Slot[] = [];
  private readonly listeners = new Set<() => void>();
  private last = 0;

  all = () => this.slots;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  add(element: HTMLElement, file: NoteFile): void {
    this.last += 1;
    this.set([...this.slots, { key: this.last, element, file }]);
  }
  remove(element: HTMLElement): void {
    this.set(this.slots.filter((slot) => slot.element !== element));
  }
  private set(next: readonly Slot[]): void {
    this.slots = next;
    for (const listener of this.listeners) listener();
  }
}

export const slotHost = Facet.define<SlotHost, SlotHost | null>({ combine: (hosts) => hosts[0] ?? null });
const hosts = new WeakMap<HTMLElement, SlotHost>();

class SlotWidget extends WidgetType {
  constructor(readonly file: NoteFile) {
    super();
  }
  eq(other: SlotWidget) {
    const { file } = this;
    const { file: next } = other;
    if (file.id !== next.id || file.kind !== next.kind) return false;
    if (file.kind !== "file" || next.kind !== "file") return true;
    return file.name === next.name && file.isPicture === next.isPicture && file.isAlone === next.isAlone;
  }
  get estimatedHeight() {
    return this.file.kind === "upload" ? 40 : -1;
  }
  toDOM(view: EditorView) {
    const { file } = this;
    const element = document.createElement(file.kind === "upload" ? "div" : "span");
    if (file.kind === "upload") element.className = "tb-note-upload";
    element.dataset.slot = file.kind === "file" && (file.isPicture || file.isAlone) ? "block" : "";
    const host = view.state.facet(slotHost);
    if (host) {
      host.add(element, file);
      hosts.set(element, host);
    }
    return element;
  }
  destroy(element: HTMLElement) {
    hosts.get(element)?.remove(element);
  }
  ignoreEvent() {
    return true;
  }
}

/** For the places in what is drawn as a whole, such as a table. */
export function leaveSlots(parent: HTMLElement): void {
  for (const element of parent.querySelectorAll<HTMLElement>("[data-slot]"))
    hosts.get(element)?.remove(element);
}

export const fileWidget = (file: Omit<Extract<NoteFile, { kind: "file" }>, "kind">) =>
  new SlotWidget({ kind: "file", ...file });

/** An upload in the notes. The text knows nothing of it; its place moves along with the text around it. */
export type UploadMark = { id: string; at: number };

/** `set` counts in the text after the change it comes with. */
export const changeUploads = StateEffect.define<{ set?: readonly UploadMark[]; drop?: string }>();

type Marks = { list: readonly UploadMark[]; rows: DecorationSet };

export const uploadMarks = StateField.define<Marks>({
  create: () => ({ list: [], rows: Decoration.none }),
  update(value, tr) {
    let { list } = value;
    if (tr.docChanged && list.length > 0) {
      list = list.map(({ id, at }) => ({ id, at: tr.changes.mapPos(at, -1) }));
    }
    for (const effect of tr.effects) {
      if (!effect.is(changeUploads)) continue;
      const { set = [], drop } = effect.value;
      const changed = new Map(set.map((mark) => [mark.id, mark]));
      const known = new Set(list.map(({ id }) => id));
      list = [
        ...list.filter(({ id }) => id !== drop).map((mark) => changed.get(mark.id) ?? mark),
        ...set.filter(({ id }) => !known.has(id)),
      ];
    }
    const looksChanged = tr.startState.field(notePreview).looks !== tr.state.field(notePreview).looks;
    if (list === value.list && (list.length === 0 || !looksChanged)) return value;
    const { doc } = tr.state;
    const { looks } = tr.state.field(notePreview);
    const rows = list.map(({ id, at }, index): Range<Decoration> => {
      const line = doc.lineAt(Math.min(at, doc.length)).number;
      // Code and tables are drawn as one, so nothing can stand between their lines.
      const last = Math.min(looks[line - 1]?.block?.last ?? line, doc.lines);
      const widget = new SlotWidget({ kind: "upload", id });
      if (last === doc.lines)
        return Decoration.widget({ widget, block: true, side: index + 1 }).range(doc.length);
      // In front of the next line, not behind this one: there, typing at the end of the line loses its break.
      return Decoration.widget({ widget, block: true, side: index - list.length }).range(
        doc.line(last + 1).from,
      );
    });
    return { list, rows: Decoration.set(rows, true) };
  },
  provide: (field) => EditorView.decorations.from(field, ({ rows }) => rows),
});

/** Puts the link to an uploaded file where its row is. The cursor stays with the text it is in. */
export function placeUpload(
  state: EditorState,
  { id, anchor }: { id: string; anchor?: Anchor },
  link: string,
): TransactionSpec {
  const doc = state.doc.toString();
  // Tried again after its answer got lost.
  if (hasLink(doc, link)) return { effects: changeUploads.of({ drop: id }) };
  const { list } = state.field(uploadMarks);
  const at = list.find((mark) => mark.id === id)?.at ?? (anchor ? findAnchor(doc, anchor) : doc.length);
  const change = linkInsertion(doc, at, link);
  const { head, empty } = state.selection.main;
  // On the blank line that the cursor is on, typing goes on below the file.
  const isHere = isEditing(state) && empty && head >= change.from && head <= change.to;
  const goesBelow = isHere && !doc.slice(change.from, change.to).trim() && !change.insert.startsWith("\n");
  const insert = goesBelow && !change.insert.endsWith("\n") ? `${change.insert}\n` : change.insert;
  const end = change.from + change.insert.trimEnd().length;
  // Files chosen after this one stay behind it.
  const later = list
    .slice(list.findIndex((mark) => mark.id === id) + 1)
    .filter((other) => linkInsertion(doc, other.at, link).from === change.from);
  return {
    changes: { ...change, insert },
    ...(goesBelow ? { selection: { anchor: change.from + insert.length } } : {}),
    effects: changeUploads.of({ drop: id, set: later.map((other) => ({ id: other.id, at: end })) }),
    annotations: isolateHistory.of("full"),
    userEvent: "input.file",
  };
}
