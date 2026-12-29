import { QueryClientProvider } from "@tanstack/react-query";
import type { UserRole, Workspace } from "@taskboard/client";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import type { WorkspaceScope } from "../api/scope";

type CurrentWorkspace = { workspace: Workspace; scope: WorkspaceScope };

const WorkspaceContext = createContext<CurrentWorkspace | null>(null);

/** The workspace of the address, for everything below: its data, its requests and what is kept for it. */
export function WorkspaceProvider({
  workspace,
  scope,
  children,
}: CurrentWorkspace & { children: ReactNode }) {
  const value = useMemo(() => ({ workspace, scope }), [workspace, scope]);
  return (
    <WorkspaceContext.Provider value={value}>
      <QueryClientProvider client={scope.qc}>{children}</QueryClientProvider>
    </WorkspaceContext.Provider>
  );
}

function useCurrent(): CurrentWorkspace {
  const current = useContext(WorkspaceContext);
  if (!current) throw new Error("There is no workspace here");
  return current;
}

export const useWorkspace = (): Workspace => useCurrent().workspace;

/** Null on the pages outside every workspace. */
export const useOptionalWorkspace = (): Workspace | null => useContext(WorkspaceContext)?.workspace ?? null;

export const useScope = (): WorkspaceScope => useCurrent().scope;

/** One's role in the workspace. It says nothing about the server, where `useServerRole` counts. */
export const useWorkspaceRole = (): UserRole => useCurrent().workspace.role;

/** For links: `<Link to="/$workspaceSlug/calendar" params={useWorkspaceParams()}>`. */
export function useWorkspaceParams(): { workspaceSlug: string } {
  const { slug } = useCurrent().workspace;
  return useMemo(() => ({ workspaceSlug: slug }), [slug]);
}
