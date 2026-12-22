import { useSyncExternalStore } from "react";
import { onSignOut } from "../../api/client";
import type { QuickCreateVars } from "../../api/hooks/quickAdd";
import { randomId } from "../../api/ownEvents";
import { settleFailedAddsOnFailure, settleFailedAddsOnSuccess } from "./failedAddsLogic";

/**
 * Quick adds the server did not take, kept so no typed title is lost: neither to the next one already
 * in the field, nor to closing the field or reloading the page. Each belongs to the place it was typed.
 */
export type FailedAdd = { id: string; place: string; text: string; message: string; vars: QuickCreateVars };

const STORAGE_KEY = "taskboard-failed-adds";
const listeners = new Set<() => void>();
let failed = load();

function load(): FailedAdd[] {
  try {
    return JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "[]") as FailedAdd[];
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

onSignOut(() => set([]));

export function findFailedAdd(id: string): FailedAdd | undefined {
  return failed.find((add) => add.id === id);
}

export function keepFailedAdd(add: Omit<FailedAdd, "id">, sourceId: string | null = null): FailedAdd {
  const kept = { ...add, id: randomId() };
  set(settleFailedAddsOnFailure(failed, sourceId, kept));
  return kept;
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
