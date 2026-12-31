import { useQueryClient } from "@tanstack/react-query";
import type { TaskComment } from "@taskboard/client";
import { useCallback, useRef, useSyncExternalStore } from "react";
import { randomId } from "../../api/ownEvents";
import { onScopeLost, scopeOf } from "../../api/scope";
import { withLinkAtEnd } from "../../lib/linkPlace";
import {
  type DraftRecord,
  draftKeyIn,
  type Message,
  onDraftStorage,
  onDraftsCleared,
  ROOT,
  readDraftRecord,
  readDraftRecords,
  SENDING,
  subscribeDrafts,
  writeDraftRecord,
} from "./drafts";
import { keepCaret } from "./keepCaret";

/**
 * The comment field of a task and the comments on their way from it. The field is one draft, which the pane
 * and Home share. Each comment that leaves it gets a draft of its own until the server has it, so whatever
 * happens to the page its text is stored exactly once: here, or back in the field.
 */

const SEPARATOR = "\n\n";
/** While a tab sends, it renews its comments, so another one can tell that nobody does any more. */
const RENEW_MS = 5_000;
export const ABANDONED_MS = 20_000;
/** The server keeps a key for 7 days. After that the same key would make a second comment. */
const KEY_AGE_MS = 6 * 24 * 60 * 60 * 1000;

export const commentKey = (scope: string, taskId: string) => draftKeyIn({ key: scope }, `${taskId}:comment`);

/** Tells this tab's own comments after a reload. A copy of the tab has it too, which does no harm. */
function readTabId(): string {
  try {
    const known = sessionStorage.getItem("taskboard-tab");
    if (known) return known;
    const made = randomId();
    sessionStorage.setItem("taskboard-tab", made);
    return made;
  } catch {
    return randomId();
  }
}
const TAB = readTabId();

type Text = Pick<DraftRecord, "value" | "returned" | "task"> | null;
type State = {
  field: Text;
  /** Whether the person changed the field in this tab; otherwise it follows what other tabs store. */
  changed: boolean;
  sending: readonly Message[];
  /** Suggested answers on their way. They were never typed, so they are only shown and never put back. */
  picked: readonly Message[];
  /** The comments the server answered with, so none of them is taken for the arrival of another one. */
  answered: ReadonlySet<string>;
  /** One after the other, so comments arrive in the order they were written. */
  queue: Promise<unknown>;
  stop: () => void;
};

const states = new Map<string, State>();
const listeners = new Set<() => void>();
const NOTHING: readonly Message[] = [];

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** How many fields and lists on screen show a task's comments, by key. */
const shown = new Map<string, number>();

/** Subscribes for one key, and forgets it once nobody shows it and nothing is on its way. */
function subscribeTo(key: string, listener: () => void): () => void {
  shown.set(key, (shown.get(key) ?? 0) + 1);
  const stop = subscribe(listener);
  return () => {
    stop();
    const left = (shown.get(key) ?? 1) - 1;
    if (left > 0) shown.set(key, left);
    else shown.delete(key);
    release(key);
  };
}

function release(key: string): void {
  const state = states.get(key);
  if (!state || shown.has(key) || state.sending.length > 0 || state.picked.length > 0) return;
  // A full storage may not have taken the text. Then this is the only place that has it.
  if (state.field && readDraftRecord(key)?.value !== state.field.value) return;
  state.stop();
  states.delete(key);
}

function stateOf(key: string): State {
  let state = states.get(key);
  if (!state) {
    state = {
      field: readDraftRecord(key),
      changed: false,
      sending: NOTHING,
      picked: NOTHING,
      answered: new Set(),
      queue: Promise.resolve(),
      stop: onDraftStorage(key, () => followStorage(key)),
    };
    states.set(key, state);
  }
  return state;
}

/** Another tab changed the field. What was typed here stays, below comments that came back over there. */
function followStorage(key: string): void {
  const state = states.get(key);
  if (!state) return;
  const next = readDraftRecord(key);
  if (!state.changed) {
    state.field = next;
  } else {
    const known = new Set(state.field?.returned?.map(({ id }) => id));
    const back = (next?.returned ?? []).filter(({ id }) => !known.has(id));
    if (back.length > 0) store(key, state, withReturned(state.field, back));
  }
  emit();
}

function store(key: string, state: State, field: Text): void {
  const mine = state.field?.value;
  state.field = field;
  state.changed = field !== null;
  if (field) writeDraftRecord(key, field);
  // Another tab may have typed something of its own there since.
  else if (readDraftRecord(key)?.value === mine) writeDraftRecord(key, null);
}

/**
 * The messages a text stands for: comments that came back and are still at its top as they were, and below
 * them the rest. So sending again makes the comments they were, each under its own key.
 */
export function splitReturned(field: Text): { returned: Message[]; rest: string } {
  let rest = field?.value ?? "";
  const returned: Message[] = [];
  for (const message of field?.returned ?? []) {
    if (!rest.startsWith(message.text)) continue;
    const after = rest.slice(message.text.length);
    if (after.trim() && !after.startsWith(SEPARATOR)) continue;
    returned.push(message);
    rest = after.trim() ? after.slice(SEPARATOR.length) : "";
  }
  return { returned, rest };
}

/** Puts comments that could not be sent above what was typed since, in the order they were sent. */
export function withReturned(field: Text, messages: readonly Message[]): Text {
  const { returned, rest } = splitReturned(field);
  const all = [...returned, ...messages].sort((a, b) => (a.id < b.id ? -1 : 1));
  const value = [...all.map(({ text }) => text), ...(rest.trim() ? [rest] : [])].join(SEPARATOR);
  return value ? { value, returned: all } : null;
}

/** Puts an old text there too, as one more that was typed: its key no longer keeps it from doubling. */
function withText(field: Text, text: string): Text {
  const { returned, rest } = splitReturned(field);
  return withReturned({ value: rest.trim() ? `${text}${SEPARATOR}${rest}` : text }, returned);
}

const putBack = (field: Text, message: Message) =>
  isTooOld(message.id) ? withText(field, message.text) : withReturned(field, [message]);

let sent = 0;
/** Sorts by time, also within one millisecond. */
function messageId(): string {
  sent += 1;
  return `${Date.now()}-${String(sent).padStart(6, "0")}-${randomId()}`;
}

/** `key` is the one of a comment field, which ends with ":comment". */
const nameOf = (key: string, id: string) => `${key}${SENDING.slice(":comment".length)}${id}`;

/** The field and the id in the name of a comment on its way; no id for every other draft. */
function splitName(name: string): { field: string; id: string } {
  const [task = "", id = ""] = name.split(SENDING);
  return { field: `${task}:comment`, id };
}

/** The names of comments on their way that are really stored; a full storage takes none. */
const stored = new Set<string>();

function keep(key: string, { id, text, key: idempotencyKey }: Message): void {
  const name = nameOf(key, id);
  writeDraftRecord(name, { value: text, idempotencyKey, picked: { tab: TAB } });
  if (readDraftRecord(name)) stored.add(name);
}

function unkeep(key: string, id: string): void {
  stored.delete(nameOf(key, id));
  writeDraftRecord(nameOf(key, id), null);
}

/** Whether this tab still sends it, and not another one that took it for abandoned or has settled it. */
function isMine(key: string, id: string): boolean {
  const record = readDraftRecord(nameOf(key, id));
  return record ? record.picked?.tab === TAB : !stored.has(nameOf(key, id));
}

export const isTooOld = (id: string, now = Date.now()) => now - Number.parseInt(id, 10) > KEY_AGE_MS;

export const isSending = (key: string, id: string): boolean =>
  states.get(key)?.sending.some((message) => message.id === id) ?? false;

/** Runs `task` once everything sent before it from this field has its answer. */
export function inTurn<T>(key: string, task: () => Promise<T>): Promise<T> {
  const state = stateOf(key);
  const turn = state.queue.then(task);
  state.queue = turn;
  return turn;
}

/** Takes everything out of the field to send it. */
export function takeComments(key: string): Message[] {
  const state = stateOf(key);
  const { returned, rest } = splitReturned(state.field);
  const typed = rest.trim();
  const asNew = (text: string): Message => ({ id: messageId(), text, key: randomId() });
  const messages = returned
    .map((message) => (isTooOld(message.id) ? asNew(message.text) : message))
    .concat(typed ? asNew(typed) : []);
  if (messages.length === 0) return messages;
  for (const message of messages) keep(key, message);
  state.sending = [...state.sending, ...messages];
  store(key, state, null);
  // The field may have taken the last of the space.
  for (const message of messages) if (!stored.has(nameOf(key, message.id))) keep(key, message);
  renew();
  emit();
  return messages;
}

function drop(key: string, id: string): Message | undefined {
  const state = states.get(key);
  const message = state?.sending.find((item) => item.id === id);
  if (state && message) state.sending = state.sending.filter((item) => item !== message);
  return message;
}

/** Shows a suggested answer as on its way. Call the result with the comment it became, or null if none. */
export function showPicked(key: string, text: string): (commentId: string | null) => void {
  const message = { id: messageId(), text, key: "" };
  const state = stateOf(key);
  state.picked = [...state.picked, message];
  emit();
  return (commentId) => {
    state.picked = state.picked.filter((item) => item !== message);
    if (commentId) state.answered = new Set([...state.answered, commentId]);
    if (states.get(key) === state) release(key);
    emit();
  };
}

/** The server has it, as the comment `commentId`. */
export function commentSent(key: string, id: string, commentId: string): void {
  const state = states.get(key);
  if (state) state.answered = new Set([...state.answered, commentId]);
  if (!drop(key, id)) return;
  unkeep(key, id);
  release(key);
  emit();
}

type ListedComment = Pick<TaskComment, "id" | "body" | "authorUserId" | "authorLabel">;

/**
 * The comments to show as on their way: without those History has already, because the list or the live
 * event was faster than the answer. Only the answer says which comment it became, so until then it is a new
 * one of the person with the same words. `before` has the comments that were there first, by message.
 */
export function notArrived(
  sending: readonly Message[],
  comments: readonly ListedComment[],
  ownUserId: string | undefined,
  answered: ReadonlySet<string>,
  before: ReadonlyMap<string, ReadonlySet<string>>,
): Message[] {
  const mine = comments.filter(
    ({ id, authorUserId, authorLabel }) =>
      authorUserId === ownUserId && !authorLabel?.startsWith("token:") && !answered.has(id),
  );
  return sending.filter((message) => {
    const index = mine.findIndex(
      ({ id, body }) => body.trim() === message.text && before.get(message.id)?.has(id) === false,
    );
    if (index >= 0) mine.splice(index, 1);
    return index < 0;
  });
}

/** What History shows as on its way. `comments` are the ones it has, once they are loaded. */
export function useNotArrived(
  taskId: string,
  comments: readonly ListedComment[] | undefined,
  ownUserId: string | undefined,
): Message[] {
  const key = commentKey(scopeOf(useQueryClient()).key, taskId);
  const typed = useSendingComments(taskId);
  const picked = useSyncExternalStore(
    subscribe,
    useCallback(() => stateOf(key).picked, [key]),
  );
  const sending = [...typed, ...picked].sort((a, b) => (a.id < b.id ? -1 : 1));
  const before = useRef(new Map<string, ReadonlySet<string>>()).current;
  for (const id of before.keys()) if (!sending.some((message) => message.id === id)) before.delete(id);
  if (comments) {
    for (const { id } of sending) if (!before.has(id)) before.set(id, new Set(comments.map((c) => c.id)));
  }
  return notArrived(sending, comments ?? [], ownUserId, stateOf(key).answered, before);
}

/** Runs when another tab stores or renews a comment on its way in this workspace. It may close any time. */
export function onOthersSending(scope: string, listener: () => void): () => void {
  const start = `${ROOT}${scope}:`;
  const onStorage = ({ key, newValue }: StorageEvent) => {
    if (newValue !== null && key?.startsWith(start) && key.includes(SENDING)) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

/**
 * Waits until a comment that another tab took over is settled: there, or here if that tab was closed and this
 * one went on. Says whether the server has it; otherwise its text is back in the field.
 */
export function settledElsewhere(key: string, id: string): Promise<boolean> {
  return new Promise((resolve) => {
    let stop = () => {};
    const look = () => {
      if (readDraftRecord(nameOf(key, id))) return;
      stop();
      const isBack = isTooOld(id) || readDraftRecord(key)?.returned?.some((message) => message.id === id);
      resolve(!isBack);
    };
    stop = subscribeDrafts(look);
    look();
  });
}

const leftToOthers = new Set<() => void>();

/** Runs when a comment that failed here is still being sent by another tab, which may be closed as well. */
export function onLeftToOthers(listener: () => void): () => void {
  leftToOthers.add(listener);
  return () => {
    leftToOthers.delete(listener);
  };
}

/**
 * The server did not take it: the text goes back into the field. Returns false when that is up to another
 * tab, which took it for abandoned and is sending it or has settled it.
 */
export function commentFailed(key: string, id: string): boolean {
  const message = drop(key, id);
  if (!message) return false;
  const mine = isMine(key, id);
  if (mine) {
    const state = stateOf(key);
    store(key, state, putBack(state.field, message));
    unkeep(key, id);
  } else {
    stored.delete(nameOf(key, id));
    for (const listener of leftToOthers) listener();
  }
  release(key);
  emit();
  return mine;
}

export function changeCommentKey(key: string, id: string, idempotencyKey: string): void {
  const state = states.get(key);
  if (!state) return;
  state.sending = state.sending.map((message) => {
    if (message.id !== id) return message;
    const changed = { ...message, key: idempotencyKey };
    if (isMine(key, id)) keep(key, changed);
    return changed;
  });
}

let renewing: ReturnType<typeof setInterval> | undefined;

function renew(): void {
  renewing ??= setInterval(() => {
    let isBusy = false;
    for (const [key, { sending }] of states) {
      for (const message of sending) {
        isBusy = true;
        if (stored.has(nameOf(key, message.id)) && isMine(key, message.id)) keep(key, message);
      }
    }
    if (isBusy) return;
    clearInterval(renewing);
    renewing = undefined;
  }, RENEW_MS);
}

export type Abandoned = { key: string; taskId: string; message: Message };

/** Whether a tab may still be sending it. One saved in the future is from before the clock was set back. */
function isRenewed({ savedAt }: DraftRecord, now: number): boolean {
  const age = now - savedAt;
  return age >= 0 && age < ABANDONED_MS;
}

/**
 * Puts comments nobody sent in time back into their fields, in any workspace. From then on they are kept as
 * long as any other text there.
 */
const putBackHere = new Set<string>();

export function keepUnsent(now = Date.now()): void {
  // Each goes on top, so the oldest comes last.
  const newestFirst = [...readDraftRecords("", true)].sort(([a], [b]) => (a < b ? 1 : -1));
  for (const [name, record] of newestFirst) {
    const { field: key, id } = splitName(name);
    if (!id || isSending(key, id) || !isTooOld(id, now) || isRenewed(record, now)) continue;
    const state = stateOf(key);
    // A full storage may not have taken the field. Then the text is in it only here, and is not added again.
    if (!putBackHere.has(name)) {
      const text = withText(state.field, record.value);
      store(key, state, text && { ...text, ...(record.task ? { task: record.task } : {}) });
      putBackHere.add(name);
    } else if (state.field) writeDraftRecord(key, state.field);
    if (readDraftRecord(key)?.value === state.field?.value) {
      unkeep(key, id);
      putBackHere.delete(name);
    }
    release(key);
  }
}
keepUnsent();

/**
 * Takes over the comments of a workspace that nobody sends any more: this tab's own from before a reload, and
 * those of a tab that was closed. `later` says that another tab may still be sending some.
 */
export function takeAbandoned(scope: string, now = Date.now()): { found: Abandoned[]; later: boolean } {
  keepUnsent(now);
  const found: Abandoned[] = [];
  let later = false;
  for (const [name, record] of readDraftRecords(`${scope}:`)) {
    const { field, id } = splitName(name);
    if (!id) continue;
    const key = `${scope}:${field}`;
    if (isSending(key, id)) continue;
    if (record.picked?.tab !== TAB && isRenewed(record, now)) {
      later = true;
      continue;
    }
    const message = { id, text: record.value, key: record.idempotencyKey ?? randomId() };
    const state = stateOf(key);
    state.sending = [...state.sending, message].sort((a, b) => (a.id < b.id ? -1 : 1));
    keep(key, message);
    found.push({ key, taskId: field.split(":")[0] ?? "", message });
  }
  if (found.length > 0) renew();
  emit();
  return { found: found.sort((a, b) => (a.message.id < b.message.id ? -1 : 1)), later };
}

/** Adds the link to an uploaded file to a comment field, whether it is on screen or not. */
export function addToComment(key: string, link: string): void {
  const state = stateOf(key);
  keepCaret(key);
  store(key, state, { returned: [], ...state.field, value: withLinkAtEnd(state.field?.value ?? "", link) });
  release(key);
  emit();
}

/** The comment field of a task, and what is on its way from it in this tab. */
export function useCommentField(taskId: string) {
  const key = commentKey(scopeOf(useQueryClient()).key, taskId);
  const field = useSyncExternalStore(
    useCallback((listener) => subscribeTo(key, listener), [key]),
    useCallback(() => stateOf(key).field, [key]),
  );
  const setText = useCallback(
    (text: string) => {
      const state = stateOf(key);
      store(key, state, text ? { value: text, returned: state.field?.returned ?? [] } : null);
      emit();
    },
    [key],
  );
  return { key, text: field?.value ?? "", setText, sending: useSendingComments(taskId) };
}

export function useSendingComments(taskId: string): readonly Message[] {
  const key = commentKey(scopeOf(useQueryClient()).key, taskId);
  return useSyncExternalStore(
    useCallback((listener) => subscribeTo(key, listener), [key]),
    useCallback(() => stateOf(key).sending, [key]),
  );
}

function forget(owner: string): void {
  for (const [key, state] of states) {
    if (!key.startsWith(`${owner}:`)) continue;
    state.stop();
    states.delete(key);
    for (const { id } of state.sending) stored.delete(nameOf(key, id));
  }
}

onDraftsCleared((owner) => {
  forget(owner);
  emit();
});

// No answer comes any more, so what was on its way is unsent text again, and shown with the rest of it.
onScopeLost(({ key: scope }) => {
  for (const [name, record] of readDraftRecords(`${scope}:`)) {
    const { field, id } = splitName(name);
    if (!id) continue;
    const key = `${scope}:${field}`;
    const state = stateOf(key);
    const message = { id, text: record.value, key: record.idempotencyKey ?? randomId() };
    const text = putBack(state.field, message);
    store(key, state, text && { ...text, ...(record.task ? { task: record.task } : {}) });
    unkeep(key, id);
  }
  forget(scope);
  emit();
});
