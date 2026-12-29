import type { QueryClient } from "@tanstack/react-query";
import type { UserRole, WorkspaceClient } from "@taskboard/client";
import { accountKeyOf } from "./accountKey";
import {
  currentMe,
  loadMe,
  makeClient,
  makeQueryClient,
  onAccountChange,
  onSignOut,
  queryClient,
  sessionFetch,
} from "./client";
import { queryKeys } from "./keys";
import type { Me } from "./me";

/**
 * Everything this tab holds of one workspace for one person: its own requests and its own cache. A late
 * answer lands in the cache it was asked for, whatever the tab shows by then, so two workspaces never
 * mix. Nothing here says which one is on screen; that is only in the address.
 */
export type WorkspaceScope = {
  /** What is kept in this browser is filed under it: the account, then the workspace's id. */
  key: string;
  account: string;
  id: string;
  api: WorkspaceClient;
  qc: QueryClient;
  /** The person was removed or the workspace archived. Nothing is sent any more and no answer arrives. */
  lost: boolean;
  /** Set while the person leaves or archives it themselves, so nobody tells them that it happened to them. */
  leaving: "left" | "archived" | null;
  /** Tells a workspace that was lost and opened again from the first time. */
  serial: number;
};

let serial = 0;

const scopes = new Map<string, WorkspaceScope>();
const byClient = new WeakMap<QueryClient, WorkspaceScope>();
const openListeners = new Set<(scope: WorkspaceScope) => void>();
const lostListeners = new Set<(scope: WorkspaceScope) => void>();

export const scopeKey = (account: string, workspaceId: string) => `${account}:${workspaceId}`;

/** Runs for every scope that opens. */
export function onScopeOpen(listener: (scope: WorkspaceScope) => void): () => void {
  openListeners.add(listener);
  return () => {
    openListeners.delete(listener);
  };
}

/** Runs once for a scope whose workspace the person can no longer use. */
export function onScopeLost(listener: (scope: WorkspaceScope) => void): () => void {
  lostListeners.add(listener);
  return () => {
    lostListeners.delete(listener);
  };
}

type Known = { account: string; isActive: (scope: string) => boolean };
const knownListeners = new Set<(known: Known) => void>();

/** Runs whenever the server says which workspaces somebody has, to drop what is kept of any other. */
export function onWorkspacesKnown(listener: (known: Known) => void): () => void {
  knownListeners.add(listener);
  return () => {
    knownListeners.delete(listener);
  };
}

const neverAnswer = () => new Promise<never>(() => {});

/** An answer that means the whole workspace is out of reach, not only what was asked for in it. */
async function saysNoAccess(response: Response): Promise<boolean> {
  if (response.status !== 404 && response.status !== 409) return false;
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  if (response.status === 409) return body?.error?.code === "workspace_archived";
  return body?.error?.message === "Workspace not found";
}

function scopedFetch(scope: () => WorkspaceScope): typeof fetch {
  return async (input, init) => {
    if (scope().lost) return await neverAnswer();
    const response = await sessionFetch(input, init);
    if (!scope().lost && (await saysNoAccess(response))) {
      // Who is signed in decides; it marks the scope as lost, and then no error is shown for this.
      await queryClient
        .fetchQuery({ queryKey: queryKeys.auth, queryFn: loadMe, staleTime: 0 })
        .catch(() => undefined);
    }
    return scope().lost ? await neverAnswer() : response;
  };
}

/** The scope of a workspace, the same one while it stays open. */
export function openScope(account: string, workspaceId: string): WorkspaceScope {
  const key = scopeKey(account, workspaceId);
  const open = scopes.get(key);
  if (open) return open;
  const scope: WorkspaceScope = {
    key,
    account,
    id: workspaceId,
    api: makeClient(scopedFetch(() => scope)).workspace(workspaceId),
    qc: makeQueryClient(),
    lost: false,
    leaving: null,
    serial: ++serial,
  };
  scopes.set(key, scope);
  byClient.set(scope.qc, scope);
  for (const listener of openListeners) listener(scope);
  return scope;
}

export const openScopes = (): WorkspaceScope[] => [...scopes.values()];

export const findScope = (key: string): WorkspaceScope | undefined => scopes.get(key);

/** The scope a workspace's query client belongs to. */
export function scopeOf(qc: QueryClient): WorkspaceScope {
  const scope = byClient.get(qc);
  if (!scope) throw new Error("This query client belongs to no workspace");
  return scope;
}

/** Requests of the workspace whose data `qc` holds. */
export const apiOf = (qc: QueryClient): WorkspaceClient => scopeOf(qc).api;

/** Oneself in the workspace whose data `qc` holds, with the role there. */
export function viewerIn(qc: QueryClient): { id: string; username: string; role: UserRole } | null {
  const me = currentMe();
  if (!me?.user) return null;
  const workspace = me.workspaces.find((item) => item.id === byClient.get(qc)?.id);
  return { id: me.user.id, username: me.user.username, role: workspace?.role ?? "member" };
}

function loseScope(scope: WorkspaceScope): void {
  scope.lost = true;
  // Whoever gets back in starts with a fresh one; a page that still shows this one keeps it.
  scopes.delete(scope.key);
  for (const listener of [...lostListeners]) listener(scope);
}

queryClient.getQueryCache().subscribe((event) => {
  if (event.type !== "updated" || event.query.queryKey[0] !== queryKeys.auth[0]) return;
  if (event.action.type !== "success") return;
  const me = event.query.state.data as Me | null | undefined;
  const account = accountKeyOf(me);
  if (!me || !account) return;
  const active = new Set(me.workspaces.filter((item) => item.archivedAt === null).map((item) => item.id));
  for (const scope of [...scopes.values()]) {
    if (scope.account === account && !active.has(scope.id)) loseScope(scope);
  }
  const isActive = (scope: string) => active.has(scope.slice(account.length + 1));
  for (const listener of [...knownListeners]) listener({ account, isActive });
});

onSignOut((deliberate) => {
  for (const scope of scopes.values()) {
    if (deliberate) scope.qc.getMutationCache().clear();
    // After an expired session the same person goes on where they were, so writes on their way stay.
    scope.qc.removeQueries();
  }
  if (deliberate) scopes.clear();
});

onAccountChange(() => {
  for (const scope of scopes.values()) {
    // Pending mutations of the previous account are no longer ours to show or wait for.
    scope.qc.getMutationCache().clear();
    scope.qc.clear();
  }
  scopes.clear();
});
