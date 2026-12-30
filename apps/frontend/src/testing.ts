import type { Workspace } from "@taskboard/client";
import { queryClient } from "./api/client";
import { queryKeys } from "./api/keys";
import type { Me } from "./api/me";
import { openScope, type WorkspaceScope } from "./api/scope";

/** Helpers for tests: people and workspaces with fake names, and a scope to work in. */

/** Storage of a browser: the stored keys are its own properties, as `Object.keys` expects. */
export class FakeStorage {
  [key: string]: unknown;
  getItem(key: string): string | null {
    return Object.hasOwn(this, key) ? (this[key] as string) : null;
  }
  setItem(key: string, value: string) {
    this[key] = value;
  }
  removeItem(key: string) {
    delete this[key];
  }
}

export function workspaceOf(id: string, fields: Partial<Workspace> = {}): Workspace {
  return {
    id,
    slug: id,
    formerSlugs: [],
    name: `Workspace ${id}`,
    archivedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    role: "member",
    owner: { id: "somebody", username: "somebody" },
    ...fields,
  };
}

export function meOf(id: string, workspaces: Workspace[] = [workspaceOf("w1")], fields = {}): Me {
  return {
    user: {
      id,
      username: id,
      email: `${id}@example.com`,
      serverRole: "member",
      createdAt: "2026-01-01T00:00:00.000Z",
      ...fields,
    },
    token: null,
    workspaces,
  };
}

/** Signs somebody in, or tells the app what became of their workspaces. */
export const hearMe = (me: Me): void => {
  queryClient.setQueryData(queryKeys.auth, me);
};

/** A workspace that is open for somebody who is signed in. */
export function openWorkspaceFor(id: string, workspace: Workspace = workspaceOf("w1")): WorkspaceScope {
  hearMe(meOf(id, [workspace]));
  return openScope(`user:${id}`, workspace.id);
}
