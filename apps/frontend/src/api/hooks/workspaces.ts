import { useMutation } from "@tanstack/react-query";
import type { Workspace } from "@taskboard/client";
import { api, queryClient } from "../client";
import { refreshAfterUserChange } from "../eventEffects";
import { queryKeys } from "../keys";
import type { Me } from "../me";

/**
 * Changes to a workspace as a whole. They are kept beside the session: leaving or archiving one closes
 * everything that belongs to it, and bringing one back starts outside it.
 */

/** Shows what the server answered in the session at once, before asking it again. */
function showWorkspace(updated: Workspace): void {
  queryClient.setQueryData<Me | null>(
    queryKeys.auth,
    (me) =>
      me && { ...me, workspaces: me.workspaces.map((item) => (item.id === updated.id ? updated : item)) },
  );
  void queryClient.invalidateQueries({ queryKey: queryKeys.serverWorkspaces });
}

export function useRenameWorkspace() {
  return useMutation(
    {
      mutationFn: ({ id, name }: { id: string; name: string }) => api.workspace(id).rename(name),
      onSuccess: showWorkspace,
    },
    queryClient,
  );
}

export function useArchiveWorkspace() {
  return useMutation(
    { mutationFn: (id: string) => api.workspace(id).archive(), onSuccess: showWorkspace },
    queryClient,
  );
}

export function useBringBackWorkspace() {
  return useMutation(
    { mutationFn: (id: string) => api.workspace(id).unarchive(), onSuccess: showWorkspace },
    queryClient,
  );
}

export function useHandOverWorkspace() {
  return useMutation(
    {
      mutationFn: ({ id, userId }: { id: string; userId: string }) => api.workspace(id).handOver(userId),
      onSuccess: (updated) => {
        showWorkspace(updated);
        refreshAfterUserChange({ onTasks: false });
      },
    },
    queryClient,
  );
}

export function useLeaveWorkspace() {
  return useMutation(
    {
      mutationFn: (id: string) => api.workspace(id).leave(),
      onSuccess: (_answer, id) => {
        queryClient.setQueryData<Me | null>(
          queryKeys.auth,
          (me) => me && { ...me, workspaces: me.workspaces.filter((item) => item.id !== id) },
        );
        void queryClient.invalidateQueries({ queryKey: queryKeys.serverWorkspaces });
      },
    },
    queryClient,
  );
}
