import type { MeResponse, SignedInUser, UserRole, Workspace } from "@taskboard/client";

/** Who is signed in, and the workspace this tab shows. */
export type Me = {
  /** `role` is the one in the workspace, which decides what its screens offer. */
  user: (SignedInUser & { role: UserRole }) | null;
  token: MeResponse["token"];
  /** Null for somebody who is in none, or only in archived ones. */
  workspace: Workspace | null;
};

export function meOf({ user, token, workspaces }: MeResponse): Me {
  const workspace = workspaces.find((item) => item.archivedAt === null) ?? null;
  return { user: user && { ...user, role: workspace?.role ?? "member" }, token, workspace };
}
