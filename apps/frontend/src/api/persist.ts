import { type DehydratedState, dehydrate, hydrate, type Query } from "@tanstack/react-query";
import { currentMe, onAccountChange, onSignOut, queryClient } from "./client";
import { queryKeys } from "./keys";
import { onScopeOpen, onWorkspacesKnown, openScopes, type WorkspaceScope } from "./scope";

/**
 * Keeps each workspace's query cache in IndexedDB, in a record of its own, so a reload or a switch
 * starts from the last known data. It only holds data of a signed-in user: signing out or a 401 empties
 * all of it, and losing a workspace that one's. Callers must confirm the session before showing it.
 */

const DB_NAME = "taskboard-cache";
const STORE = "cache";
const MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const SAVE_DELAY_MS = 1000;

type SavedCache = { build: string; savedAt: number; state: DehydratedState };

const recordOf = ({ key }: Pick<WorkspaceScope, "key">) => `queries:${key}`;

/** Lists worth painting on a reload. Leaves out API tokens, people, the trash and search results. */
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
const saveTimers = new Map<WorkspaceScope, ReturnType<typeof setTimeout>>();

function clearSaved(): void {
  signOuts += 1;
  for (const timer of saveTimers.values()) clearTimeout(timer);
  saveTimers.clear();
  void run("readwrite", (store) => store.clear());
}

const restored = new WeakMap<WorkspaceScope, Promise<void>>();
const done = new WeakSet<WorkspaceScope>();

export const isRestored = (scope: WorkspaceScope): boolean => done.has(scope);

/**
 * Loads a workspace's saved cache, once. Everything restored is marked stale, so pages refetch it when
 * they mount.
 */
export function restoreScope(scope: WorkspaceScope): Promise<void> {
  let running = restored.get(scope);
  if (!running) {
    running = restore(scope).finally(() => done.add(scope));
    restored.set(scope, running);
  }
  return running;
}

/** The entry file's name carries a content hash, so data saved by another build is never read. */
let build = "";

async function restore(scope: WorkspaceScope): Promise<void> {
  if (!build) return;
  const startedAt = signOuts;
  const saved = await run<SavedCache | undefined>("readonly", (store) => store.get(recordOf(scope)));
  if (!saved || signOuts !== startedAt || scope.lost) return;
  if (saved.build !== build || Date.now() - saved.savedAt > MAX_AGE_MS) {
    void run("readwrite", (store) => store.delete(recordOf(scope)));
    return;
  }
  const queries = saved.state.queries.map((query) => ({
    ...query,
    state: { ...query.state, isInvalidated: true },
  }));
  hydrate(scope.qc, { queries });
}

function save(scope: WorkspaceScope): void {
  saveTimers.delete(scope);
  if (scope.lost) return;
  const state = dehydrate(scope.qc, { shouldDehydrateQuery: isSaved, shouldDehydrateMutation: () => false });
  const record: SavedCache = { build, savedAt: Date.now(), state };
  void run("readwrite", (store) => store.put(record, recordOf(scope)));
}

/** Saves a workspace's cache shortly after it changes. */
function follow(scope: WorkspaceScope): void {
  scope.qc.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" && event.type !== "removed") return;
    if (!currentMe() || saveTimers.has(scope)) return;
    saveTimers.set(
      scope,
      setTimeout(() => save(scope), SAVE_DELAY_MS),
    );
  });
}

/** Removes the copies of workspaces somebody lost, now or while this browser was closed. */
async function clearLost(account: string, isActive: (scope: string) => boolean): Promise<void> {
  const start = recordOf({ key: "" });
  const names = (await run("readonly", (store) => store.getAllKeys())) ?? [];
  for (const name of names.map(String)) {
    const scope = name.slice(start.length);
    if (!name.startsWith(`${start}${account}:`) || isActive(scope)) continue;
    void run("readwrite", (store) => store.delete(name));
  }
}

/** Starts saving, and clears everything on sign-out in this or another tab. */
export function persistCaches(currentBuild: string): void {
  build = currentBuild;
  const channel = "BroadcastChannel" in window ? new BroadcastChannel(DB_NAME) : undefined;
  onSignOut(() => {
    clearSaved();
    channel?.postMessage("signed-out");
  });
  onAccountChange(() => clearSaved());
  onWorkspacesKnown(({ account, isActive }) => void clearLost(account, isActive));
  if (channel) {
    // The other tab's session is this tab's too: ask the server, which answers 401.
    channel.onmessage = () => {
      clearSaved();
      if (currentMe()) void queryClient.refetchQueries({ queryKey: queryKeys.auth });
    };
  }

  for (const scope of openScopes()) follow(scope);
  onScopeOpen(follow);
  // A tab closed right after a change would lose it; the save is only a write to local storage.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "hidden") return;
    for (const [scope, timer] of [...saveTimers]) {
      clearTimeout(timer);
      save(scope);
    }
  });
}
