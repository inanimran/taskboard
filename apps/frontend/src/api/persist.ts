import {
  type DehydratedState,
  dehydrate,
  hydrate,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import type { MeResponse } from "@taskboard/client";
import { accountKeyOf } from "./accountKey";
import { onAccountChange, onSignOut } from "./client";
import { queryKeys } from "./keys";

/**
 * Keeps the query cache in IndexedDB so a reload starts from the last known data. It only holds data
 * of a signed-in user: signing out or a 401 empties it, and nothing is saved until someone signs in.
 * Callers must still confirm the session before showing restored data.
 */

const DB_NAME = "taskboard-cache";
const STORE = "cache";
const RECORD = "queries";
const MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const SAVE_DELAY_MS = 1000;

type SavedCache = { build: string; savedAt: number; owner: string; state: DehydratedState };

/** Lists worth painting on a reload. Leaves out auth, API tokens, the trash and search results. */
const SAVED_ROOTS = new Set(["boards", "board", "task", "home", "agent-changes", "calendar", "settings"]);

function isSaved({ queryKey, state }: Query): boolean {
  if (state.status !== "success" || !SAVED_ROOTS.has(String(queryKey[0]))) return false;
  const filters = queryKey[3];
  const isTextSearch = queryKey[2] === "cards" && typeof filters === "object" && filters && "q" in filters;
  return !isTextSearch;
}

let opened: Promise<IDBDatabase> | undefined;

function openDb(): Promise<IDBDatabase> {
  opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return opened;
}

async function run<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T | undefined> {
  try {
    const db = await openDb();
    return await new Promise<T>((resolve, reject) => {
      const request = action(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } catch {
    // Private windows and full disks can refuse storage; the app then just starts cold.
    return undefined;
  }
}

/** Raised by every sign-out, so a restore or save that was under way doesn't bring data back. */
let signOuts = 0;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function clearSaved(): void {
  signOuts += 1;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  void run("readwrite", (store) => store.clear());
}

/** Loads the saved cache. Everything restored is marked stale, so pages refetch it when they mount. */
export async function restoreCache(qc: QueryClient, build: string): Promise<void> {
  const startedAt = signOuts;
  const owner = accountKeyOf(qc.getQueryData<MeResponse>(queryKeys.auth));
  if (!owner) return;
  const saved = await run<SavedCache | undefined>("readonly", (store) => store.get(RECORD));
  if (!saved || signOuts !== startedAt) return;
  if (saved.build !== build || saved.owner !== owner || Date.now() - saved.savedAt > MAX_AGE_MS) {
    void run("readwrite", (store) => store.clear());
    return;
  }
  const queries = saved.state.queries.map((query) => ({
    ...query,
    state: { ...query.state, isInvalidated: true },
  }));
  hydrate(qc, { queries });
}

/** Saves the cache shortly after it changes, and clears it on sign-out in this or another tab. */
export function persistCache(qc: QueryClient, build: string): void {
  const channel = "BroadcastChannel" in window ? new BroadcastChannel(DB_NAME) : undefined;
  onSignOut(() => {
    clearSaved();
    channel?.postMessage("signed-out");
  });
  onAccountChange(() => clearSaved());
  if (channel) {
    // The other tab's session is this tab's too: ask the server, which answers 401.
    channel.onmessage = () => {
      clearSaved();
      if (qc.getQueryData(queryKeys.auth)) void qc.refetchQueries({ queryKey: queryKeys.auth });
    };
  }

  const save = () => {
    saveTimer = undefined;
    const me = qc.getQueryData<MeResponse | null>(queryKeys.auth);
    const owner = accountKeyOf(me);
    if (!owner) return;
    const state = dehydrate(qc, { shouldDehydrateQuery: isSaved, shouldDehydrateMutation: () => false });
    const record: SavedCache = { build, savedAt: Date.now(), owner, state };
    void run("readwrite", (store) => store.put(record, RECORD));
  };

  qc.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" && event.type !== "removed") return;
    if (event.query.queryKey[0] === queryKeys.auth[0]) return;
    saveTimer ??= setTimeout(save, SAVE_DELAY_MS);
  });
  // A tab closed right after a change would lose it; the save is only a write to local storage.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden" || saveTimer === undefined) return;
    clearTimeout(saveTimer);
    save();
  });
}
