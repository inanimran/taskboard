import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import {
  currentAccount,
  currentMe,
  onAccountChange,
  onSignOut,
  queryClient,
  wasSignedOut,
} from "../../api/client";
import { findTaskInCaches } from "../../api/hooks/taskCaches";
import { queryKeys } from "../../api/keys";
import type { Me } from "../../api/me";
import { randomId } from "../../api/ownEvents";
import { findScope, onScopeLost, scopeOf, type WorkspaceScope } from "../../api/scope";

export const ROOT = "taskboard-draft:";

/**
 * Every draft belongs to one person in one workspace, and its key says which: the scope's key, then what
 * it is for. So neither a tab that still shows somebody else nor one in another workspace reads,
 * overwrites or clears it, and a save that ends late still finds the draft it began with.
 */
export const draftKeyIn = (scope: Pick<WorkspaceScope, "key">, name: string) => `${scope.key}:${name}`;

/** The key of a draft of the workspace on screen. */
export function useDraftKey(name: string): string {
  return draftKeyIn(scopeOf(useQueryClient()), name);
}

/** In the name of a comment on its way, between its field and its id. */
export const SENDING = ":comment:sending:";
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
  /** The identifier of the task it was typed on, to name the text once the task is out of reach. */
  task?: string;
  /** What was chosen next to the text, by name: ids, and where its dates are plain words. */
  picked?: Record<string, string>;
  /** Comments at the top of the text that were sent and came back, each with the key it was sent under. */
  returned?: Message[];
  savedAt: number;
};

/** A text on its way as a whole. `id` sorts by when it was sent; the key makes sending it twice harmless. */
export type Message = { id: string; text: string; key: string };

function emit() {
  for (const listener of listeners) listener();
}

/** Runs `listener` when any stored draft changes. */
export function subscribeDrafts(listener: () => void) {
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

const textsOf = (values: object): Record<string, string> =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === "string"));

const isMessage = (value: Partial<Message> | null): value is Message =>
  [value?.id, value?.text, value?.key].every((part) => typeof part === "string");

export function parseDraftRecord(raw: string | null, anyAge = false): DraftRecord | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DraftRecord> | null;
    if (!parsed || typeof parsed !== "object" || typeof parsed.value !== "string") {
      return null;
    }
    if (typeof parsed.savedAt !== "number" || (!anyAge && isExpired(parsed.savedAt))) {
      return null;
    }
    return {
      value: parsed.value,
      base: typeof parsed.base === "string" ? parsed.base : null,
      sent: typeof parsed.sent === "string" ? parsed.sent : null,
      idempotencyKey: typeof parsed.idempotencyKey === "string" ? parsed.idempotencyKey : null,
      ...(typeof parsed.task === "string" ? { task: parsed.task } : {}),
      ...(parsed.picked && typeof parsed.picked === "object" ? { picked: textsOf(parsed.picked) } : {}),
      ...(Array.isArray(parsed.returned) ? { returned: parsed.returned.filter(isMessage) } : {}),
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

export function readDraftRecord(key: string): DraftRecord | null {
  try {
    return parseDraftRecord(localStorage.getItem(`${ROOT}${key}`));
  } catch {
    return null;
  }
}

function pruneExpired(name: string): void {
  try {
    const raw = localStorage.getItem(name);
    if (raw === null || parseDraftRecord(raw) !== null) return;
    // A comment that was never sent goes back into its field instead, see `keepUnsent`.
    if (name.includes(SENDING) && parseDraftRecord(raw, true) !== null) return;
    localStorage.removeItem(name);
  } catch {
    try {
      localStorage.removeItem(name);
    } catch {
      // Ignore storage access errors.
    }
  }
}

export function pruneExpiredDraft(key: string): void {
  pruneExpired(`${ROOT}${key}`);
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

const taskNames = new Map<string, string>();

/** The identifier of the task a draft is on, while its workspace is open. */
function taskNameOf(key: string): string | undefined {
  const known = taskNames.get(key);
  if (known) return known;
  // `user:<id>:<workspace>:<task>:<field>`; the first two make the account.
  const [kind, accountId, workspaceId, taskId] = key.split(":");
  const scope = findScope(`${kind}:${accountId}:${workspaceId}`);
  const name = taskId && scope ? findTaskInCaches(scope.qc, taskId)?.identifier : undefined;
  if (name) taskNames.set(key, name);
  return name;
}

/**
 * What was typed in this tab and is not sent, by key. Signing out in another tab clears the stored drafts;
 * the person who was typing here still gets their own back from this.
 */
const typedHere = new Map<string, DraftRecord>();

/** The unsent drafts of an account, by key: what was typed in this tab, and unless `onlyHere` all others. */
export function knownDrafts(account: string, onlyHere = false): Map<string, DraftRecord> {
  const found = new Map([...typedHere].filter(([key]) => key.startsWith(`${account}:`)));
  const stored = onlyHere ? [] : readDraftRecords(`${account}:`);
  for (const [rest, record] of stored) found.set(`${account}:${rest}`, record);
  for (const [key, record] of found) {
    if (key.endsWith("new-board:request") || !record.value.trim()) found.delete(key);
  }
  return found;
}

export function writeDraftRecord(
  key: string,
  record: {
    value: string;
    base?: string | null;
    sent?: string | null;
    idempotencyKey?: string | null;
    picked?: Record<string, string>;
    returned?: Message[];
    task?: string;
  } | null,
): void {
  if (!draftBlock.blocked) {
    try {
      if (record === null) {
        typedHere.delete(key);
        localStorage.removeItem(`${ROOT}${key}`);
      } else {
        const task = taskNameOf(key) ?? record.task;
        const payload: DraftRecord = {
          value: record.value,
          base: record.base ?? null,
          sent: record.sent ?? null,
          idempotencyKey: record.idempotencyKey ?? null,
          ...(task ? { task } : {}),
          ...(record.picked ? { picked: record.picked } : {}),
          ...(record.returned?.length ? { returned: record.returned } : {}),
          savedAt: Date.now(),
        };
        typedHere.set(key, payload);
        localStorage.setItem(`${ROOT}${key}`, JSON.stringify(payload));
      }
    } catch {
      // Ignore storage access errors in private mode.
    }
  }
  emit();
}

const storedNames = (start: string) =>
  Object.keys(localStorage).filter((name) => name.startsWith(`${ROOT}${start}:`));

/** `owner` is an account, for all of its workspaces, or the key of one scope. */
function removeStoredDrafts(owner: string | null): void {
  try {
    for (const name of storedNames(owner ?? "nobody")) localStorage.removeItem(name);
  } catch {
    // Ignore storage access errors.
  }
}

const clearedListeners = new Set<(owner: string) => void>();

/** Runs when the drafts of an account or of one scope are cleared, with its key. */
export function onDraftsCleared(listener: (owner: string) => void): () => void {
  clearedListeners.add(listener);
  return () => {
    clearedListeners.delete(listener);
  };
}

/** Removes the drafts of an account or of one scope, and forgets their sends. */
export function clearDrafts(owner: string | null): void {
  removeStoredDrafts(owner);
  for (const listener of clearedListeners) listener(owner ?? "nobody");
  for (const known of [senderStates, typedHere]) {
    for (const key of known.keys()) if (key.startsWith(`${owner ?? "nobody"}:`)) known.delete(key);
  }
  emit();
}

/** A stored text nobody has sent or saved yet. `name` is its key without the scope's. */
export type UnsentDraft = { name: string; value: string; task?: string };

/** The stored texts of an account or of one scope that wait to be sent or saved, the oldest first. */
export function unsentDrafts(owner: string | null): UnsentDraft[] {
  try {
    const found = storedNames(owner ?? "nobody").flatMap((stored) => {
      const name = stored.slice(`${ROOT}${owner ?? "nobody"}:`.length);
      const record = parseDraftRecord(localStorage.getItem(stored));
      if (name.endsWith("new-board:request") || !record?.value.trim()) return [];
      const { value, task, savedAt } = record;
      return [{ savedAt, draft: { name, value, ...(task ? { task } : {}) } }];
    });
    return found.sort((a, b) => a.savedAt - b.savedAt).map(({ draft }) => draft);
  } catch {
    return [];
  }
}

/** The scopes of an account that have drafts in this browser. */
export function scopesWithDrafts(account: string): string[] {
  try {
    const start = `${ROOT}${account}:`;
    const ids = storedNames(account).map((name) => name.slice(start.length).split(":")[0] ?? "");
    return [...new Set(ids)].filter(Boolean).map((id) => `${account}:${id}`);
  } catch {
    return [];
  }
}

/** Whether an account or one scope has stored text waiting to be sent or saved. */
export const hasUnsavedDraftText = (owner: string | null = currentAccount()): boolean =>
  unsentDrafts(owner).length > 0;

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
export function useStoredDraft(name: string): [string | null, (value: string | null) => void] {
  const key = useDraftKey(name);
  useEffect(() => {
    pruneExpiredDraft(key);
  }, [key]);

  const get = useCallback(() => readDraft(key), [key]);
  const value = useSyncExternalStore(subscribeDrafts, get, () => null);
  const set = useCallback((next: string | null) => writeDraft(key, next), [key]);
  return [value, set];
}

/**
 * The stored drafts whose key starts with `prefix`, the one saved longest ago first. The map's keys are
 * what follows the prefix. `anyAge` also finds those that count as expired.
 */
export function readDraftRecords(prefix: string, anyAge = false): Map<string, DraftRecord> {
  try {
    const start = `${ROOT}${prefix}`;
    const found = Object.keys(localStorage)
      .filter((key) => key.startsWith(start))
      .flatMap((key) => {
        const record = parseDraftRecord(localStorage.getItem(key), anyAge);
        return record ? [[key.slice(start.length), record] as const] : [];
      });
    return new Map(found.sort(([, a], [, b]) => a.savedAt - b.savedAt));
  } catch {
    return new Map();
  }
}

/** A task's stored texts, one per field that has any. */
function readTaskDrafts(taskKey: string): Array<{ field: string; value: string }> {
  try {
    const prefix = `${ROOT}${taskKey}:`;
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(prefix))
      .sort()
      .flatMap((key) => {
        const value = readDraft(key.slice(ROOT.length));
        return value?.trim() ? [{ field: key.slice(prefix.length), value }] : [];
      });
  } catch {
    return [];
  }
}

export function useTaskDrafts(taskId: string): Array<{ field: string; value: string }> {
  const key = useDraftKey(taskId);
  const get = useCallback(() => JSON.stringify(readTaskDrafts(key)), [key]);
  const stored = useSyncExternalStore(subscribeDrafts, get, () => "[]");
  return useMemo(() => JSON.parse(stored) as ReturnType<typeof readTaskDrafts>, [stored]);
}

/** Like `useStoredDraft`, with the server value the draft started from. */
export function useStoredDraftRecord(name: string): DraftRecord | null {
  const key = useDraftKey(name);
  useEffect(() => {
    pruneExpiredDraft(key);
  }, [key]);

  // The snapshot has to be a primitive: a freshly parsed record would never compare equal.
  const get = useCallback(() => JSON.stringify(readDraftRecord(key)), [key]);
  const stored = useSyncExternalStore(subscribeDrafts, get, () => "null");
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
export function useDraftSender(name: string, separator = "\n\n") {
  const key = useDraftKey(name);
  const getSnapshot = useCallback(() => {
    const state = senderState(key);
    return JSON.stringify({ record: state.record, revision: state.revision, send: state.send });
  }, [key]);
  const snapshot = useSyncExternalStore(subscribeDrafts, getSnapshot, () => "null");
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

const signedOutElsewhereListeners = new Set<() => void>();

/** Runs when another tab signed this account out, before this one drops what was typed in it. */
export function onSignedOutElsewhere(listener: () => void): () => void {
  signedOutElsewhereListeners.add(listener);
  return () => {
    signedOutElsewhereListeners.delete(listener);
  };
}

function storedChange(key: string, record: DraftRecord | null): void {
  // Sent or dropped in another tab, unless that one is signing out and clears them all.
  if (!record && !wasSignedOut(currentAccount())) typedHere.delete(key);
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
        for (const listener of signedOutElsewhereListeners) listener();
        draftBlock = draftBlockAfterSignOut(draftBlock, true);
        clearDrafts(account);
      } else if (event.data === "signed-in") {
        const me = currentMe();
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
    if (!event.key.startsWith(ROOT)) return;
    storedChange(event.key.slice(ROOT.length), parseDraftRecord(event.newValue));
  });
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.query.queryKey[0] !== queryKeys.auth[0]) return;
    const action = event.action;
    if (action.type === "fetch") {
      draftBlock = draftBlockAfterFetch(draftBlock);
      return;
    }
    if (action.type !== "success") return;
    const data = event.query.state.data as Me | null | undefined;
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

// Nothing on its way there is answered any more, so what was being sent counts as unsent text again.
onScopeLost(({ key }) => {
  for (const name of senderStates.keys()) {
    if (name.startsWith(`${key}:`)) senderStates.delete(name);
  }
});
