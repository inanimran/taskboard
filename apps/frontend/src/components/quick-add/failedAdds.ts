import { useSyncExternalStore } from "react";
import { onAccountChange, onSignOut } from "../../api/client";
import type { QuickCreateVars } from "../../api/hooks/quickAdd";
import { randomId } from "../../api/ownEvents";
import { settleFailedAddsOnFailure, settleFailedAddsOnSuccess } from "./failedAddsLogic";

/**
 * Quick adds the server did not take, kept so no typed title is lost: neither to the next one already
 * in the field, nor to closing the field or reloading the page. Each belongs to the place it was typed.
 */
export type FailedAdd = {
  id: string;
  place: string;
  text: string;
  message: string;
  vars: QuickCreateVars;
  savedAt: number;
};

const STORAGE_KEY = "taskboard-failed-adds";
const KEY_AGE_MS = 6 * 24 * 60 * 60 * 1000;
const listeners = new Set<() => void>();
const inFlight = new Set<string>();
let failed = load();

function load(): FailedAdd[] {
  try {
    const raw = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "[]") as FailedAdd[];
    if (!Array.isArray(raw)) return [];
    const now = Date.now();
    return raw.map((add) => ({
      ...add,
      savedAt: typeof add.savedAt === "number" && Number.isFinite(add.savedAt) ? add.savedAt : now,
    }));
  } catch {
    return [];
  }
}

function set(next: FailedAdd[]) {
  failed = next;
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Without storage they last until the page is reloaded.
  }
  for (const listener of listeners) listener();
}

function clearFailedAdds() {
  inFlight.clear();
  set([]);
}

onSignOut((deliberate) => {
  if (!deliberate) return;
  clearFailedAdds();
});
onAccountChange(clearFailedAdds);

export function findFailedAdd(id: string): FailedAdd | undefined {
  return failed.find((add) => add.id === id);
}

/** Whether any failed add still holds text. */
export function hasFailedAdds(): boolean {
  return failed.some((add) => add.text.trim().length > 0);
}

/** Marks a failed add as being sent, shared by every Retry button on the page. */
export function beginFailedAddSend(id: string): boolean {
  if (!findFailedAdd(id) || inFlight.has(id)) return false;
  inFlight.add(id);
  return true;
}

export function endFailedAddSend(id: string): void {
  inFlight.delete(id);
}

export function keepFailedAdd(
  add: Omit<FailedAdd, "id" | "savedAt">,
  sourceId: string | null = null,
): FailedAdd {
  const kept = { ...add, id: randomId(), savedAt: Date.now() };
  set(settleFailedAddsOnFailure(failed, sourceId, kept));
  return kept;
}

/** The vars to retry an add with: a key saved over 6 days ago is replaced. */
export function retryVars(add: FailedAdd, now = Date.now()): QuickCreateVars {
  if (add.vars.idempotencyKey && now - add.savedAt <= KEY_AGE_MS) return add.vars;
  return { ...add.vars, idempotencyKey: randomId() };
}

/** Replaces the key kept for a failed add after a conflict or gone reply. */
export function setFailedAddKey(id: string, idempotencyKey: string): void {
  const add = findFailedAdd(id);
  if (!add || add.vars.idempotencyKey === idempotencyKey) return;
  set(failed.map((item) => (item.id === id ? { ...item, vars: { ...item.vars, idempotencyKey } } : item)));
}

/** Removes a source add once a submit of the same text succeeded. */
export function resolveFailedAddOnSuccess(sourceId: string | null, submittedText: string): void {
  const next = settleFailedAddsOnSuccess(failed, sourceId, submittedText);
  if (next !== failed) set(next);
}

/** Returns false when it was already taken, for example by another Retry button. */
export function takeFailedAdd(id: string): boolean {
  const rest = failed.filter((add) => add.id !== id);
  if (rest.length === failed.length) return false;
  set(rest);
  return true;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Failed adds of one place, or of every place when `place` is null. */
export function useFailedAdds(place: string | null): FailedAdd[] {
  return useSyncExternalStore(subscribe, () => failed).filter((add) => place === null || add.place === place);
}
