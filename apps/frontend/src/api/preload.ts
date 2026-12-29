import type { QueryClient } from "@tanstack/react-query";
import { activeWorkspaces } from "../lib/places";
import { accountKeyOf } from "./accountKey";
import { currentMe, queryClient } from "./client";
import { queryKeys } from "./keys";
import type { Me } from "./me";
import { isRestored, restoreScope } from "./persist";
import { meQuery } from "./queries";
import { openScope, type WorkspaceScope } from "./scope";

/** Loading a workspace's data before its page renders. Nothing here throws, and nothing starts before sign-in. */

function isSignedIn(me: Me | null | undefined): boolean {
  return Boolean(me && (me.user || me.token));
}

/**
 * Runs `load` only once the session is known to be signed in, so no page data is requested (and
 * logged as 401) before login. It never starts another session request when one already failed.
 */
function whenSignedIn(load: () => void): void {
  const cached = queryClient.getQueryData<Me | null>(queryKeys.auth);
  if (isSignedIn(cached)) {
    load();
    return;
  }
  if (cached !== undefined) return;
  const state = queryClient.getQueryState(queryKeys.auth);
  if (!state) {
    void queryClient.prefetchQuery(meQuery).then(() => {
      if (isSignedIn(currentMe())) load();
    });
    return;
  }
  if (state.status !== "pending") return;
  const pending = queryClient.getQueryCache().find<Me | null>({ queryKey: queryKeys.auth })?.promise;
  if (!pending) return;
  void pending.then(
    (me) => {
      if (isSignedIn(me)) load();
    },
    () => undefined,
  );
}

/** The scope of an address, once the session says that it is one of the person's own. */
export function scopeAt(slug: string): WorkspaceScope | null {
  const me = currentMe();
  const account = accountKeyOf(me);
  const wanted = slug.toLowerCase();
  const workspace = activeWorkspaces(me?.workspaces).find((item) => item.slug === wanted);
  return account && workspace ? openScope(account, workspace.id) : null;
}

export function inWorkspace(slug: string, load: (qc: QueryClient) => void): void {
  whenSignedIn(() => {
    const scope = scopeAt(slug);
    if (!scope) return;
    void restoreScope(scope);
    load(scope.qc);
  });
}

const RESTORE_LIMIT_MS = 300;

/** Holds a switch to another workspace until its saved data is there, so the page never flashes empty. */
export function restoreForSwitch(slug: string): Promise<void> | undefined {
  const scope = scopeAt(slug);
  if (!scope || isRestored(scope)) return undefined;
  return Promise.race([
    restoreScope(scope),
    new Promise<void>((resolve) => setTimeout(resolve, RESTORE_LIMIT_MS)),
  ]);
}
