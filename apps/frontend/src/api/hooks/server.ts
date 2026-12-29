import { useMutation, useQuery } from "@tanstack/react-query";
import type {
  Account,
  CreateAccountInput,
  CreateWorkspaceInput,
  OwnerCandidate,
  ResetLink,
  ServerWorkspace,
  UpdateAccountInput,
} from "@taskboard/client";
import { api, queryClient } from "../client";
import { refreshAfterUserChange } from "../eventEffects";
import { queryKeys } from "../keys";

/**
 * What the server's owner and admins look after: accounts, password links and the list of workspaces.
 * None of it is inside a workspace, so it is kept beside the session, not with a workspace's data.
 */

const refresh = (...keys: Array<readonly unknown[]>) => {
  for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
};

export function useAccounts(enabled = true) {
  return useQuery<Account[]>(
    { queryKey: queryKeys.accounts, queryFn: () => api.server.accounts.list(), enabled, staleTime: 60_000 },
    queryClient,
  );
}

export function useResetLinks(enabled = true) {
  return useQuery<ResetLink[]>(
    {
      queryKey: queryKeys.resetLinks,
      queryFn: () => api.server.resetLinks.list(),
      enabled,
      staleTime: 60_000,
    },
    queryClient,
  );
}

export function useServerWorkspaces(enabled = true) {
  return useQuery<ServerWorkspace[]>(
    {
      queryKey: queryKeys.serverWorkspaces,
      queryFn: () => api.server.workspaces.list(),
      enabled,
      staleTime: 60_000,
    },
    queryClient,
  );
}

/** Who could take over a workspace whose owner is turned off. */
export function useOwnerCandidates(workspaceId: string | undefined) {
  return useQuery<OwnerCandidate[]>(
    {
      queryKey: queryKeys.ownerCandidates(workspaceId ?? ""),
      queryFn: () => api.server.workspaces.ownerCandidates(workspaceId ?? ""),
      enabled: Boolean(workspaceId),
      staleTime: 0,
    },
    queryClient,
  );
}

export function useCreateAccount() {
  return useMutation(
    {
      gcTime: 0,
      mutationFn: ({ idempotencyKey, ...input }: CreateAccountInput & { idempotencyKey?: string }) =>
        api.server.accounts.create(input, { idempotencyKey }),
      onSettled: () => refreshAfterUserChange({ onTasks: false }),
    },
    queryClient,
  );
}

export function useUpdateAccount() {
  return useMutation(
    {
      mutationFn: ({ id, patch }: { id: string; patch: UpdateAccountInput }) =>
        api.server.accounts.update(id, patch),
      onSettled: () => refreshAfterUserChange({ onTasks: true }),
    },
    queryClient,
  );
}

export function useSetAccountPassword() {
  return useMutation(
    {
      gcTime: 0,
      mutationFn: ({ id, password }: { id: string; password: string }) =>
        api.server.accounts.setPassword(id, password),
      // A new password also revokes that person's open reset link.
      onSettled: () => refresh(queryKeys.accounts, queryKeys.resetLinks),
    },
    queryClient,
  );
}

export function useCreateResetLink() {
  return useMutation(
    {
      gcTime: 0,
      mutationFn: ({ userId, idempotencyKey }: { userId: string; idempotencyKey?: string }) =>
        api.server.resetLinks.create(userId, { idempotencyKey }),
      onSettled: () => refresh(queryKeys.resetLinks),
    },
    queryClient,
  );
}

export function useRevokeResetLink() {
  return useMutation(
    {
      mutationFn: (id: string) => api.server.resetLinks.revoke(id),
      onSettled: () => refresh(queryKeys.resetLinks),
    },
    queryClient,
  );
}

/** Lists and the session show a workspace; both are asked for again, and awaited so a new address opens. */
async function refreshWorkspaces(): Promise<void> {
  refresh(queryKeys.serverWorkspaces);
  await queryClient.refetchQueries({ queryKey: queryKeys.auth });
}

export function useCreateWorkspace() {
  return useMutation(
    {
      gcTime: 0,
      mutationFn: ({ idempotencyKey, ...input }: CreateWorkspaceInput & { idempotencyKey?: string }) =>
        api.server.workspaces.create(input, { idempotencyKey }),
      onSuccess: refreshWorkspaces,
    },
    queryClient,
  );
}

export function useChangeAddress() {
  return useMutation(
    {
      mutationFn: ({ id, slug }: { id: string; slug: string }) => api.server.workspaces.setAddress(id, slug),
      onSuccess: refreshWorkspaces,
    },
    queryClient,
  );
}

export function useSetOwner() {
  return useMutation(
    {
      mutationFn: ({ id, userId }: { id: string; userId: string }) =>
        api.server.workspaces.setOwner(id, userId),
      onSuccess: async () => {
        refreshAfterUserChange({ onTasks: false });
        await refreshWorkspaces();
      },
    },
    queryClient,
  );
}
