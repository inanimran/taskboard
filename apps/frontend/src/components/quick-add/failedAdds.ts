import { useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { currentAccount, onAccountChange, onSignOut } from "../../api/client";
import type { QuickCreateVars } from "../../api/hooks/quickAdd";
import { randomId } from "../../api/ownEvents";
import { onScopeLost, scopeOf } from "../../api/scope";
import type { PlainDate } from "../../lib/quickAdd";
import { settleFailedAddsOnFailure, settleFailedAddsOnSuccess } from "./failedAddsLogic";

/**
 * Quick adds the server did not take, kept so no typed title is lost: neither to the next one already
 * in the field, nor to closing the field or reloading the page. Each belongs to the place it was typed.
 * One that is on its way for the first time is here too, unseen, until the server has answered.
 */
export type FailedAdd = {
  id: string;
  place: string;
  text: string;
  /** Dates in it that are plain words. */
  plainDates?: readonly PlainDate[];
  message: string;
  vars: QuickCreateVars;
  savedAt: number;
  sending?: true;
  /** What was sent under the same key before the text was edited, the latest last. Any may have arrived. */
  earlier?: QuickCreateVars[];
  /** The task an earlier request made, when somebody has changed it since and this no longer fits. */
  existing?: string;
};

const UNANSWERED = "The server had not answered yet. Trying again does not add it twice.";

/** The same key goes with the next try, so an add that did arrive is not made again. */
function asUnanswered({ sending, ...add }: FailedAdd): FailedAdd {
  return sending ? { ...add, message: UNANSWERED } : add;
}

const ROOT = "taskboard-failed-adds:";
const KEY_AGE_MS = 6 * 24 * 60 * 60 * 1000;

function load(scope: string): FailedAdd[] {
  try {
    const raw = JSON.parse(sessionStorage.getItem(`${ROOT}${scope}`) ?? "[]") as FailedAdd[];
    if (!Array.isArray(raw)) return [];
    const now = Date.now();
    return raw.map((add) => ({
      ...asUnanswered(add),
      savedAt: typeof add.savedAt === "number" && Number.isFinite(add.savedAt) ? add.savedAt : now,
    }));
  } catch {
    return [];
  }
}

/** The failed adds of one person in one workspace. */
class FailedAdds {
  private list: FailedAdd[];
  private readonly inFlight = new Set<string>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly scope: string) {
    this.list = load(scope);
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  all = () => this.list;

  private set(next: FailedAdd[]) {
    this.list = next;
    try {
      if (next.length) sessionStorage.setItem(`${ROOT}${this.scope}`, JSON.stringify(next));
      else sessionStorage.removeItem(`${ROOT}${this.scope}`);
    } catch {
      // Without storage they last until the page is reloaded.
    }
    for (const listener of this.listeners) listener();
  }

  find(id: string): FailedAdd | undefined {
    return this.list.find((add) => add.id === id);
  }

  /** Keeps an add from the moment it leaves the field. Returns its id, to say how it went. */
  startSending(add: Pick<FailedAdd, "place" | "text" | "plainDates" | "vars">): string {
    const id = randomId();
    this.set([...this.list, { ...add, id, message: "", savedAt: Date.now(), sending: true }]);
    return id;
  }

  /** An edited add takes the place of the one it was made from, from the moment it leaves the field. */
  startSendingEdit(id: string, edit: Pick<FailedAdd, "text" | "plainDates" | "vars">): void {
    this.set(
      this.list.map((add) => {
        if (add.id !== id) return add;
        // Under a new key, what was sent before can no longer be asked for.
        const isSameKey = add.vars.idempotencyKey === edit.vars.idempotencyKey;
        const earlier = isSameKey ? [...(add.earlier ?? []), add.vars] : [];
        return { ...add, ...edit, earlier, existing: undefined, message: "", sending: true as const };
      }),
    );
  }

  /** Marks a failed add as being sent, shared by every Retry button on the page. */
  beginSend(id: string): boolean {
    if (!this.find(id) || this.inFlight.has(id)) return false;
    this.inFlight.add(id);
    return true;
  }

  endSend(id: string): void {
    this.inFlight.delete(id);
  }

  keep(add: Omit<FailedAdd, "id" | "savedAt">, sourceId: string | null = null): FailedAdd {
    const kept = { ...add, id: randomId(), savedAt: Date.now() };
    this.set(settleFailedAddsOnFailure(this.list, sourceId, kept));
    return kept;
  }

  /** Replaces the key kept for a failed add after a conflict or gone reply. */
  setKey(id: string, idempotencyKey: string): void {
    const add = this.find(id);
    if (!add || add.vars.idempotencyKey === idempotencyKey) return;
    this.set(
      this.list.map((item) =>
        item.id === id ? { ...item, vars: { ...item.vars, idempotencyKey }, earlier: [] } : item,
      ),
    );
  }

  /** Removes a source add once a submit of the same text succeeded. */
  resolve(sourceId: string | null, submittedText: string): void {
    const next = settleFailedAddsOnSuccess(this.list, sourceId, submittedText);
    if (next !== this.list) this.set(next);
  }

  /** Returns false when it was already taken, for example by another Retry button. */
  take(id: string): boolean {
    const rest = this.list.filter((add) => add.id !== id);
    if (rest.length === this.list.length) return false;
    this.set(rest);
    return true;
  }

  clear(): void {
    this.inFlight.clear();
    this.set([]);
  }

  /** No answer comes any more. */
  stopSending(): void {
    this.inFlight.clear();
    if (this.list.some((add) => add.sending)) this.set(this.list.map(asUnanswered));
  }
}

const stores = new Map<string, FailedAdds>();

export function failedAddsOf(scope: string): FailedAdds {
  let store = stores.get(scope);
  if (!store) {
    store = new FailedAdds(scope);
    stores.set(scope, store);
  }
  return store;
}

/** The scopes of an account that have failed adds in this tab. */
export function scopesWithFailedAdds(account: string | null): string[] {
  try {
    const start = `${ROOT}${account ?? "nobody"}:`;
    return Object.keys(sessionStorage)
      .filter((name) => name.startsWith(start))
      .map((name) => name.slice(ROOT.length));
  } catch {
    return [...stores.keys()].filter((scope) => scope.startsWith(`${account}:`));
  }
}

/** Whether an account has a failed add that still holds text, in any workspace. */
export const hasFailedAdds = (account: string | null = currentAccount()): boolean =>
  scopesWithFailedAdds(account).some((scope) =>
    failedAddsOf(scope)
      .all()
      .some((add) => add.text.trim()),
  );

function clearFailedAdds(account: string | null): void {
  for (const scope of scopesWithFailedAdds(account)) failedAddsOf(scope).clear();
}

onSignOut((deliberate) => {
  if (deliberate) clearFailedAdds(currentAccount());
});
onAccountChange(clearFailedAdds);
onScopeLost(({ key }) => stores.get(key)?.stopSending());

/** The vars to retry an add with: a key saved over 6 days ago is replaced. */
export function retryVars(add: FailedAdd, now = Date.now()): QuickCreateVars {
  if (add.vars.idempotencyKey && now - add.savedAt <= KEY_AGE_MS) return add.vars;
  return { ...add.vars, idempotencyKey: randomId() };
}

/** The failed adds of the workspace on screen. */
export const useFailedAddStore = (): FailedAdds => failedAddsOf(scopeOf(useQueryClient()).key);

/** Failed adds of one place, or of every place when `place` is null. */
export function useFailedAdds(place: string | null): FailedAdd[] {
  const store = useFailedAddStore();
  return useSyncExternalStore(store.subscribe, store.all).filter(
    (add) => !add.sending && (place === null || add.place === place),
  );
}
