import type { MeResponse } from "@taskboard/client";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { currentAccount, onAccountChange, onSignOut, queryClient } from "../../api/client";
import { queryKeys } from "../../api/keys";
import { randomId } from "../../api/ownEvents";

const ROOT = "taskboard-draft:";

/**
 * Where an account's drafts are stored. Each has its own place, so a tab that still shows the previous
 * person neither reads, overwrites nor clears what the one signed in now has typed.
 */
const prefixOf = (account = currentAccount()) => `${ROOT}${account ?? "nobody"}:`;

export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const listeners = new Set<() => void>();
const storageListeners = new Map<string, Set<() => void>>();
let draftChannel: BroadcastChannel | null = null;

export type DraftBlock = { blocked: boolean; epoch: number; fetch: number };

/** A sign-out only stops draft writes when it was deliberate; an expired session keeps them. */
export function draftBlockAfterSignOut(block: DraftBlock, deliberate: boolean): DraftBlock {
  if (!deliberate) return block;
  return { ...block, blocked: true, epoch: block.epoch + 1 };
}

/** Remembers which sign-out epoch the current `me` request started in. */
export function draftBlockAfterFetch(block: DraftBlock): DraftBlock {
  return { ...block, fetch: block.epoch };
}

/** Lifts the block only for an authenticated answer whose request began after the sign-out. */
export function draftBlockAfterAnswer(
  block: DraftBlock,
  authenticated: boolean,
  startedEpoch: number,
): DraftBlock {
  if (!authenticated || !block.blocked || startedEpoch !== block.epoch) return block;
  return { ...block, blocked: false };
}

let draftBlock: DraftBlock = { blocked: false, epoch: 0, fetch: -1 };

export type DraftRecord = {
  value: string;
  /** The server value the draft started from; null when it isn't known. */
  base: string | null;
  /** The text of a save that was sent and may have arrived; null when there was none. */
  sent: string | null;
  /** Key sent with the create this draft belongs to, while the text is unchanged. */
  idempotencyKey: string | null;
  savedAt: number;
};

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Runs `listener` when another tab changes the stored draft of `key`. */
export function onDraftStorage(key: string, listener: () => void): () => void {
  let set = storageListeners.get(key);
  if (!set) {
    set = new Set();
    storageListeners.set(key, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set?.size === 0) storageListeners.delete(key);
  };
}

function isExpired(savedAt: number, now = Date.now()): boolean {
  return !Number.isFinite(savedAt) || now - savedAt > DRAFT_TTL_MS;
}

export function parseDraftRecord(raw: string | null): DraftRecord | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DraftRecord> | null;
    if (!parsed || typeof parsed !== "object" || typeof parsed.value !== "string") {
      return null;
    }
    if (typeof parsed.savedAt !== "number" || isExpired(parsed.savedAt)) {
      return null;
    }
    return {
      value: parsed.value,
      base: typeof parsed.base === "string" ? parsed.base : null,
      sent: typeof parsed.sent === "string" ? parsed.sent : null,
      idempotencyKey: typeof parsed.idempotencyKey === "string" ? parsed.idempotencyKey : null,
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

export function readDraftRecord(key: string): DraftRecord | null {
  try {
    return parseDraftRecord(localStorage.getItem(`${prefixOf()}${key}`));
  } catch {
    return null;
  }
}

function pruneExpired(name: string): void {
  try {
    const raw = localStorage.getItem(name);
    if (raw !== null && parseDraftRecord(raw) === null) localStorage.removeItem(name);
  } catch {
    try {
      localStorage.removeItem(name);
    } catch {
      // Ignore storage access errors.
    }
  }
}

export function pruneExpiredDraft(key: string): void {
  pruneExpired(`${prefixOf()}${key}`);
}

/** Removes every expired draft, whoever wrote it, once when the app starts. */
export function sweepExpiredDrafts(): void {
  try {
    const names = Object.keys(localStorage).filter((name) => name.startsWith(ROOT));
    for (const name of names) pruneExpired(name);
  } catch {
    // Ignore storage access errors.
  }
}

export function writeDraftRecord(
  key: string,
  record: {
    value: string;
    base?: string | null;
    sent?: string | null;
    idempotencyKey?: string | null;
  } | null,
): void {
  if (!draftBlock.blocked) {
    try {
      if (record === null) {
        localStorage.removeItem(`${prefixOf()}${key}`);
      } else {
        const payload: DraftRecord = {
          value: record.value,
          base: record.base ?? null,
          sent: record.sent ?? null,
          idempotencyKey: record.idempotencyKey ?? null,
          savedAt: Date.now(),
        };
        localStorage.setItem(`${prefixOf()}${key}`, JSON.stringify(payload));
      }
    } catch {
      // Ignore storage access errors in private mode.
    }
  }
  emit();
}

function removeStoredDrafts(account: string | null): void {
  try {
    const prefix = prefixOf(account);
    const names = Object.keys(localStorage).filter((name) => name.startsWith(prefix));
    for (const name of names) localStorage.removeItem(name);
  } catch {
    // Ignore storage access errors.
  }
}

/** Removes the drafts of the account this tab showed until now, and forgets their sends. */
function clearDrafts(account: string | null): void {
  removeStoredDrafts(account);
  senderStates.clear();
  emit();
}

/** Whether any stored draft has text waiting to be sent or saved. */
export function hasUnsavedDraftText(): boolean {
  try {
    const prefix = prefixOf();
    return Object.keys(localStorage)
      .filter((name) => name.startsWith(prefix))
      .some((name) => {
        const key = name.slice(prefix.length);
        if (key === "new-board:request") return false;
        const record = readDraftRecord(key);
        return Boolean(record?.value.trim());
      });
  } catch {
    return false;
  }
}

export function readDraft(key: string): string | null {
  return readDraftRecord(key)?.value ?? null;
}

export function writeDraft(key: string, value: string | null): void {
  writeDraftRecord(key, value === null ? null : { value });
}

/**
 * Draft persisted in localStorage so unsaved edits survive closing and reopening the pane.
 * Returns `null` when no non-expired draft is stored.
 */
export function useStoredDraft(key: string): [string | null, (value: string | null) => void] {
  useEffect(() => {
    pruneExpiredDraft(key);
  }, [key]);

  const get = useCallback(() => readDraft(key), [key]);
  const value = useSyncExternalStore(subscribe, get, () => null);
  const set = useCallback((next: string | null) => writeDraft(key, next), [key]);
  return [value, set];
}

/**
 * The stored drafts whose key starts with `prefix`, the one saved longest ago first. The map's keys are
 * what follows the prefix.
 */
export function readDraftRecords(prefix: string): Map<string, DraftRecord> {
  try {
    const mine = prefixOf();
    const start = `${mine}${prefix}`;
    const found = Object.keys(localStorage)
      .filter((key) => key.startsWith(start))
      .flatMap((key) => {
        const record = readDraftRecord(key.slice(mine.length));
        return record ? [[key.slice(start.length), record] as const] : [];
      });
    return new Map(found.sort(([, a], [, b]) => a.savedAt - b.savedAt));
  } catch {
    return new Map();
  }
}

/** A task's stored texts, one per field that has any. */
function readTaskDrafts(taskId: string): Array<{ field: string; value: string }> {
  try {
    const mine = prefixOf();
    const prefix = `${mine}${taskId}:`;
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(prefix))
      .sort()
      .flatMap((key) => {
        const value = readDraft(key.slice(mine.length));
        return value?.trim() ? [{ field: key.slice(prefix.length), value }] : [];
      });
  } catch {
    return [];
  }
}

export function useTaskDrafts(taskId: string): Array<{ field: string; value: string }> {
  const get = useCallback(() => JSON.stringify(readTaskDrafts(taskId)), [taskId]);
  const stored = useSyncExternalStore(subscribe, get, () => "[]");
  return useMemo(() => JSON.parse(stored) as ReturnType<typeof readTaskDrafts>, [stored]);
}

/** Like `useStoredDraft`, with the server value the draft started from. */
export function useStoredDraftRecord(key: string): DraftRecord | null {
  useEffect(() => {
    pruneExpiredDraft(key);
  }, [key]);

  // The snapshot has to be a primitive: a freshly parsed record would never compare equal.
  const get = useCallback(() => JSON.stringify(readDraftRecord(key)), [key]);
  const stored = useSyncExternalStore(subscribe, get, () => "null");
  return useMemo(() => JSON.parse(stored) as DraftRecord | null, [stored]);
}

/** The stored text after sending `sent` failed: its text first, then anything typed since. */
export function draftAfterSendFailure(sent: string, current: string | null, separator = "\n\n"): string {
  return current && current !== sent ? `${sent}${separator}${current}` : sent;
}

/** The key to keep with `nextValue`: the same while the text is unchanged, a new one on an edit. */
export function nextDraftIdempotencyKey(
  previous: { value: string; idempotencyKey: string | null } | null,
  nextValue: string | null,
  sending: boolean,
  makeKey: () => string = randomId,
): string | null {
  if (!nextValue) return null;
  if (!sending && previous?.idempotencyKey && previous.value === nextValue) {
    return previous.idempotencyKey;
  }
  return makeKey();
}

/** A tab's in-memory copy of a draft: what it shows, and whether its owner changed it here. */
export type DraftCopy = { record: DraftRecord | null; changed: boolean };

/** The copy to show after another tab stored `next`: follows it unless this tab changed the text. */
export function followStoredDraft(copy: DraftCopy, next: DraftRecord | null): DraftCopy {
  return copy.changed ? copy : { record: next, changed: false };
}

type SenderState = DraftCopy & {
  /** Bumped on every edit, so a reply only clears a draft that was not edited since it began. */
  revision: number;
  send: { text: string; key: string; revision: number } | null;
};

const senderStates = new Map<string, SenderState>();

function senderState(key: string): SenderState {
  let state = senderStates.get(key);
  if (!state) {
    state = { record: readDraftRecord(key), changed: false, revision: 0, send: null };
    senderStates.set(key, state);
  }
  return state;
}

function draftRecord(
  value: string,
  idempotencyKey: string | null,
  base: string | null = null,
  sent: string | null = null,
): DraftRecord {
  return { value, base, sent, idempotencyKey, savedAt: Date.now() };
}

function saveSender(key: string, state: SenderState, record: DraftRecord | null, changed = true): void {
  state.record = record;
  state.changed = changed;
  writeDraftRecord(key, record);
}

/**
 * A stored draft that is sent as a whole message. It stays stored until the server takes it, so
 * closing the tab while it is on its way still brings it back; on success only newer text stays.
 */
export function useDraftSender(key: string, separator = "\n\n") {
  const getSnapshot = useCallback(() => {
    const state = senderState(key);
    return JSON.stringify({ record: state.record, revision: state.revision, send: state.send });
  }, [key]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, () => "null");
  const data = useMemo(
    () =>
      snapshot === "null"
        ? { record: null, revision: 0, send: null }
        : (JSON.parse(snapshot) as {
            record: DraftRecord | null;
            revision: number;
            send: SenderState["send"];
          }),
    [snapshot],
  );
  const hidden =
    data.send !== null &&
    data.send.revision === data.revision &&
    data.send.text === (data.record?.value ?? null);
  const value = hidden ? null : (data.record?.value ?? null);
  const sending = data.send !== null;
  const setValue = useCallback(
    (next: string | null) => {
      const state = senderState(key);
      const record = state.record;
      state.revision += 1;
      const text = next || null;
      const idempotencyKey = nextDraftIdempotencyKey(record, text, state.send !== null);
      saveSender(key, state, text === null ? null : draftRecord(text, idempotencyKey));
    },
    [key],
  );
  const beginSend = useCallback(
    (sent: string): string | null => {
      const state = senderState(key);
      if (state.send !== null) return null;
      const record = state.record;
      const idempotencyKey = record?.idempotencyKey ?? randomId();
      state.send = { text: sent, key: idempotencyKey, revision: state.revision };
      if (!record || record.value !== sent || record.idempotencyKey !== idempotencyKey) {
        saveSender(key, state, draftRecord(sent, idempotencyKey));
      } else {
        emit();
      }
      return idempotencyKey;
    },
    [key],
  );
  const failSend = useCallback(
    (sent: string) => {
      const state = senderState(key);
      const send = state.send;
      if (!send || send.text !== sent) return;
      state.send = null;
      const record = state.record;
      const current = record?.value ?? null;
      const edited = state.revision !== send.revision;
      if (!edited && current === sent) {
        if (!record?.idempotencyKey) saveSender(key, state, draftRecord(sent, send.key));
        else emit();
        return;
      }
      if (edited && current === null) {
        saveSender(key, state, draftRecord(sent, send.key));
        return;
      }
      const value = draftAfterSendFailure(sent, current, separator);
      const idempotencyKey = nextDraftIdempotencyKey(record, value, false);
      saveSender(key, state, draftRecord(value, idempotencyKey));
    },
    [key, separator],
  );
  const succeedSend = useCallback(
    (sent: string) => {
      const state = senderState(key);
      const send = state.send;
      if (!send || send.text !== sent) return;
      state.send = null;
      const edited = state.revision !== send.revision;
      if (!edited) {
        saveSender(key, state, null, false);
        return;
      }
      const record = state.record;
      if (record && !record.idempotencyKey) {
        saveSender(key, state, draftRecord(record.value, randomId(), record.base, record.sent));
      } else {
        emit();
      }
    },
    [key],
  );
  const changeSendKey = useCallback(
    (nextKey: string) => {
      const state = senderState(key);
      const send = state.send;
      if (!send) return;
      state.send = { ...send, key: nextKey };
      const record = state.record;
      if (!record || record.value === send.text) {
        if (!record || record.idempotencyKey !== nextKey) {
          saveSender(key, state, draftRecord(send.text, nextKey, record?.base ?? null, record?.sent ?? null));
          return;
        }
      }
      emit();
    },
    [key],
  );
  return { value, sending, setValue, beginSend, failSend, succeedSend, changeSendKey };
}

function storedChange(key: string, record: DraftRecord | null): void {
  const state = senderStates.get(key);
  if (state) {
    const next = followStoredDraft({ record: state.record, changed: state.changed }, record);
    if (next.record !== state.record) {
      state.record = next.record;
      state.changed = next.changed;
      state.revision += 1;
    }
  }
  emit();
  for (const listener of storageListeners.get(key) ?? []) listener();
}

// Drafts expire after a week; clean them out once as the app loads.
if (typeof window !== "undefined") {
  sweepExpiredDrafts();
  draftChannel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("taskboard-drafts");
  if (draftChannel) {
    draftChannel.onmessage = (event) => {
      if (event.data?.signedOut !== undefined) {
        const account = event.data.signedOut as string | null;
        // It can arrive late, when this tab already shows somebody else.
        if (account !== currentAccount()) return removeStoredDrafts(account);
        draftBlock = draftBlockAfterSignOut(draftBlock, true);
        clearDrafts(account);
      } else if (event.data === "signed-in") {
        const me = queryClient.getQueryData<MeResponse | null>(queryKeys.auth);
        if (draftBlock.blocked || (!me?.user && !me?.token))
          void queryClient.refetchQueries({ queryKey: queryKeys.auth });
      }
    };
  }
  window.addEventListener("storage", (event) => {
    if (event.storageArea && event.storageArea !== localStorage) return;
    if (event.key === null) {
      for (const key of new Set([...senderStates.keys(), ...storageListeners.keys()])) {
        storedChange(key, null);
      }
      return;
    }
    const prefix = prefixOf();
    if (!event.key.startsWith(prefix)) return;
    storedChange(event.key.slice(prefix.length), parseDraftRecord(event.newValue));
  });
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.query.queryKey[0] !== queryKeys.auth[0]) return;
    const action = event.action;
    if (action.type === "fetch") {
      draftBlock = draftBlockAfterFetch(draftBlock);
      return;
    }
    if (action.type !== "success") return;
    const data = event.query.state.data as MeResponse | null | undefined;
    if (!data?.user && !data?.token) return;
    const startedEpoch = action.manual ? draftBlock.epoch : draftBlock.fetch;
    if (startedEpoch !== draftBlock.epoch) return;
    draftBlock = draftBlockAfterAnswer(draftBlock, true, startedEpoch);
    draftChannel?.postMessage("signed-in");
  });
}

onSignOut((deliberate) => {
  if (!deliberate) return;
  draftBlock = draftBlockAfterSignOut(draftBlock, true);
  const account = currentAccount();
  clearDrafts(account);
  draftChannel?.postMessage({ signedOut: account });
});

onAccountChange(clearDrafts);
