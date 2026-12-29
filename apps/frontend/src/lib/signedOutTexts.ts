import { useSyncExternalStore } from "react";
import { accountKeyOf } from "../api/accountKey";
import {
  currentAccount,
  currentMe,
  lastAccount,
  onAccountChange,
  onRefusedActions,
  onSessionEnd,
  onSignOut,
  queryClient,
  refusedActions,
  wasSignedOut,
} from "../api/client";
import { queryKeys } from "../api/keys";
import type { Me } from "../api/me";
import { openScopes } from "../api/scope";
import { failedAddsOf, scopesWithFailedAdds } from "../components/quick-add/failedAdds";
import {
  type DraftRecord,
  knownDrafts,
  onSignedOutElsewhere,
  readDraftRecord,
  writeDraftRecord,
} from "../components/task-pane/drafts";
import {
  describeDraft,
  freeTypedName,
  hasOwnPlace,
  rememberLeftBehind,
  settleOffered,
  takeTypedTexts,
  type UnsavedText,
} from "./unsavedTexts";

/** A text as it was when the session ended. `id` is its draft's key; adds that failed have no draft. */
type KeptText = UnsavedText & { draft: Omit<DraftRecord, "savedAt"> | null };

/**
 * What somebody had not saved when their session ended without them signing out here: their account was
 * turned off, their password was reset, it expired, or another tab signed out. It is kept for this tab only,
 * so they can copy it from the sign-in page, also after a reload, and nobody can once the tab is closed.
 *
 * `elsewhere`: they signed out themselves, in another tab. Whoever is at the sign-in page then need not be
 * them any more, so it shows no text. The same person still gets back what they typed in this tab.
 */
type SignedOut = { account: string; elsewhere: boolean; texts: KeptText[]; seen: boolean };

const KEY = "taskboard-session-ended";
const listeners = new Set<() => void>();

function read(): SignedOut | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as SignedOut | null;
    if (!kept || kept.account === lastAccount()) return kept;
    // Somebody else has signed in here since, maybe in another tab. It must not come back after them.
    sessionStorage.removeItem(KEY);
    return null;
  } catch {
    return null;
  }
}

let current: SignedOut | null = read();

function keep(next: SignedOut | null): void {
  current = next;
  try {
    if (next) sessionStorage.setItem(KEY, JSON.stringify(next));
    else sessionStorage.removeItem(KEY);
  } catch {
    // Without storage it lasts until the page is reloaded.
  }
  for (const listener of listeners) listener();
}

const placeOf = (key: string) => {
  const [kind, accountId, workspaceId, ...name] = key.split(":");
  return { scope: `${kind}:${accountId}:${workspaceId}`, name: name.join(":") };
};

/** Collects every unsaved text of the person, while their fields are still on screen. */
function collect(): void {
  const account = currentAccount();
  if (!account) return;
  const elsewhere = wasSignedOut(account);
  const workspaces = currentMe()?.workspaces ?? [];
  // The other tab said that it clears what is stored, so only what was typed in this one comes back.
  const drafts = knownDrafts(account, elsewhere);
  for (const scope of openScopes()) {
    for (const { name, text } of takeTypedTexts(scope)) {
      const key = `${scope.key}:${name}`;
      drafts.set(key, { value: text, base: null, sent: null, idempotencyKey: null, savedAt: Date.now() });
      // Another tab has cleared this browser on purpose, so then it stays out of what tabs share.
      if (elsewhere) continue;
      writeDraftRecord(key, { value: text });
      rememberLeftBehind(scope.key, [{ id: name }]);
    }
  }
  const labelIn = (scope: string, label: string) => {
    const workspace = workspaces.length > 1 && workspaces.find((item) => scope === `${account}:${item.id}`);
    return workspace ? `${workspace.name} · ${label}` : label;
  };
  const texts: KeptText[] = [...drafts].map(([key, { savedAt: _, ...draft }]) => {
    const { scope, name } = placeOf(key);
    const { value: text, task } = draft;
    return {
      id: key,
      label: labelIn(scope, describeDraft({ name, ...(task ? { task } : {}) })),
      text,
      draft,
    };
  });
  for (const scope of scopesWithFailedAdds(account)) {
    for (const { id, text } of failedAddsOf(scope).all()) {
      if (text.trim())
        texts.push({ id: `failed:${id}`, label: labelIn(scope, "Quick add"), text, draft: null });
    }
  }
  // It can be noticed twice: from the other tab, and then from the server.
  const before = current?.account === account ? current.texts : [];
  const known = new Set(texts.map(({ id }) => id));
  keep({
    account,
    elsewhere,
    texts: [...before.filter(({ id }) => !known.has(id)), ...texts],
    seen: false,
  });
}

/**
 * Puts texts back that were cleared meanwhile, for the same person. The rest was never away. A field that
 * has another text by now keeps that one, and the one from here is offered beside it.
 */
function giveBack({ texts }: SignedOut): void {
  for (const { id, draft } of texts) {
    if (!draft) continue;
    const { scope, name } = placeOf(id);
    const stored = readDraftRecord(id);
    if (!stored) writeDraftRecord(id, draft);
    if (stored && stored.value !== draft.value) {
      const label = describeDraft({ name, ...(draft.task ? { task: draft.task } : {}) });
      const free = freeTypedName(scope, label);
      writeDraftRecord(`${scope}:${free}`, { value: draft.value });
      rememberLeftBehind(scope, [{ id: free }]);
    } else if (!hasOwnPlace(name)) rememberLeftBehind(scope, [{ id: name }]);
  }
}

onSessionEnd(collect);
onSignedOutElsewhere(collect);
onSignOut((deliberate) => {
  if (deliberate) keep(null);
});
onAccountChange(() => keep(null));
queryClient.getQueryCache().subscribe((event) => {
  if (event.type !== "updated" || event.query.queryKey[0] !== queryKeys.auth[0]) return;
  if (event.action.type !== "success" || !current) return;
  const account = accountKeyOf(event.query.state.data as Me | null | undefined);
  if (!account) return;
  const back = current;
  keep(null);
  if (back.account === account) giveBack(back);
});

if (typeof window !== "undefined") {
  window.addEventListener("storage", ({ key }) => {
    // Another person signed in in another tab, which this page has not heard from the server yet.
    if (key === "taskboard-account" && current && lastAccount() !== current.account) keep(null);
  });
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Whether something somebody did was not carried out, because the session was over already. */
export const useRefusedActions = (): boolean => useSyncExternalStore(onRefusedActions, refusedActions) > 0;

/** How the last session in this tab ended, for the sign-in page; null when it was signed out here. */
export const useSignedOut = (): SignedOut | null => useSyncExternalStore(subscribe, () => current);

/** Whether the person who was here last did not leave by signing out. */
export function sessionEnded(): boolean {
  const account = currentAccount();
  return account !== null && !wasSignedOut(account);
}

/** The texts have been shown and closed. They stay for the person when they sign in again. */
export function closeSignedOutTexts(): void {
  if (current) keep({ ...current, seen: true });
}

/** These were copied, so ones that were only on screen need not be offered once more. */
export function copiedSignedOutTexts(ids: readonly string[]): void {
  if (!current) return;
  const done = ids.filter((id) => !hasOwnPlace(placeOf(id).name));
  for (const id of done) settleOffered(placeOf(id).scope, [placeOf(id).name]);
  const isDone = new Set(done);
  // Still shown until this is closed, but not given back.
  keep({
    ...current,
    texts: current.texts.map((text) => (isDone.has(text.id) ? { ...text, draft: null } : text)),
  });
}
