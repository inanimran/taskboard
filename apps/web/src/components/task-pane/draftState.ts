/**
 * What a text field knows about its unsaved text and the server's value. Pure, so every order of typing,
 * saving, failing and changes made elsewhere can be tested without a browser.
 */
export type DraftState = {
  text: string;
  /**
   * The server value `text` started from; a save tells the server to refuse if it holds another one.
   * Null when a stored draft doesn't say: then `text` always conflicts until the user picks.
   */
  base: string | null;
  /** Another value the server has while `text` has unsaved edits. Nothing is saved until the user picks. */
  theirs: string | null;
  /** The text of the save in flight. */
  sending: string | null;
  /** The last text sent in a save whose result is not confirmed yet. */
  sent: string | null;
  /** A server value that arrived during that save and is neither its start nor its result. */
  seen: string | null;
};

/** The server trims texts, so surrounding whitespace is never a change. */
const same = (a: string, b: string) => a.trim() === b.trim();

const settledOn = (server: string): DraftState => ({
  text: server,
  base: server,
  theirs: null,
  sending: null,
  sent: null,
  seen: null,
});

/** The state a field opens with, given the draft stored by an earlier visit. */
export function openDraft(
  server: string,
  draft: { value: string; base: string | null; sent?: string | null } | null,
): DraftState {
  if (!draft) return settledOn(server);
  const sent = draft.sent ?? null;
  const state = { ...settledOn(server), text: draft.value, sent };
  if (draft.base !== null && same(draft.value, draft.base)) return settledOn(server);
  // The save that was in flight or failed without an answer arrived: its text is the new start.
  if (sent !== null && same(server, sent)) return { ...state, base: server, sent: null };
  if (draft.base === null) {
    return same(draft.value, server)
      ? { ...state, base: server, sent: null }
      : { ...state, base: null, theirs: server };
  }
  if (draft.base === server) return state;
  // An equal server value may be a cached prediction of a save that never arrived, so `base` stays and
  // the draft counts as unsaved until the server confirms it.
  return { ...state, base: draft.base, theirs: same(draft.value, server) ? null : server };
}

/** The text a title undo should put back to, or null when this focus saved nothing or ended where it began. */
export function titleUndoFrom(start: string, saved: string | null): string | null {
  return saved === null || same(start, saved) ? null : saved;
}

/** Whether the user changed the text since it last matched the server. */
export const isDirty = (s: DraftState) => s.base === null || !same(s.text, s.base);

/** Whether a draft opened with a task can be saved by itself: the server still holds its start. */
export const savesOnOpen = (s: DraftState) => isDirty(s) && s.theirs === null && s.base !== null;

/** Whether the text holds something that is neither saved nor being saved. */
export const isUnsaved = (s: DraftState) => (s.sending === null ? isDirty(s) : !same(s.text, s.sending));

export const typed = (s: DraftState, text: string): DraftState => ({ ...s, text });

export function serverChanged(s: DraftState, server: string): DraftState {
  if (s.sending !== null) {
    return same(server, s.sending) || server === s.base ? s : { ...s, seen: server };
  }
  if (s.sent !== null && same(server, s.sent)) {
    return { ...s, base: server, sent: null, theirs: null };
  }
  if (server === s.base) return s.theirs === null ? s : { ...s, theirs: null };
  if (!isDirty(s)) return settledOn(server);
  if (same(server, s.text)) return { ...s, base: server, sent: null, theirs: null };
  return { ...s, theirs: server };
}

/** Starts a save, or returns null when there is nothing to save or the user has to pick first. */
export function startSave(s: DraftState): (DraftState & { base: string }) | null {
  const { base, text } = s;
  if (s.sending !== null || s.theirs !== null || base === null || !isDirty(s)) return null;
  return { ...s, base, sending: text, sent: text, seen: null };
}

/**
 * The save worked and stored `server`. The server only took it over the value it started from, so any
 * other value that showed up meanwhile is a newer one.
 */
export function saveDone(s: DraftState, server: string): DraftState {
  const done = { ...s, base: server, sending: null, sent: null, seen: null };
  return s.seen === null ? done : serverChanged(done, s.seen);
}

/** The save failed. `current` is the server's value when it refused because its text had changed. */
export function saveFailed(s: DraftState, current: string | null = s.seen): DraftState {
  // Without an answer the save may still have arrived, so `sent` stays until the server tells.
  const idle = { ...s, sending: null, seen: null };
  return current === null ? idle : serverChanged({ ...idle, sent: null }, current);
}

/** Leaves the field: unchanged text gives way to the server's exact value. */
export function leave(s: DraftState): DraftState {
  const server = s.theirs ?? s.base;
  return s.sending !== null || isDirty(s) || server === null ? s : settledOn(server);
}

/** Drops unsaved edits, except in a conflict, where only an explicit choice may drop a text. */
export const revert = (s: DraftState): DraftState =>
  s.theirs === null ? { ...s, text: s.sending ?? s.base ?? s.text, sent: s.sending } : s;

export const keepMine = (s: DraftState): DraftState =>
  s.theirs === null ? s : { ...s, base: s.theirs, sent: null, theirs: null };

export const takeTheirs = (s: DraftState): DraftState => (s.theirs === null ? s : settledOn(s.theirs));

/** The one part of `before` to replace to get `after`: from the first difference to the last. */
export function changedPart(before: string, after: string): { from: number; to: number; insert: string } {
  const shorter = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < shorter && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < shorter - prefix && before.at(-1 - suffix) === after.at(-1 - suffix)) suffix += 1;
  return { from: prefix, to: before.length - suffix, insert: after.slice(prefix, after.length - suffix) };
}

/** Where a caret at `position` belongs after `before` was replaced by `after`. */
export function moveCaret(before: string, after: string, position: number): number {
  const { from, to } = changedPart(before, after);
  if (position <= from) return position;
  // After the changed part it keeps its distance from the end; inside it, it moves to that part's end.
  return after.length - (before.length - Math.max(position, to));
}
