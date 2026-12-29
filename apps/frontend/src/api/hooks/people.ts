import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Invite, ListedApiToken, UserRole } from "@taskboard/client";
import { api } from "../client";
import { refreshAfterUserChange } from "../eventEffects";
import { queryKeys } from "../keys";
import { apiOf, scopeOf } from "../scope";

/** The people of the workspace on screen and the links into it. Accounts as such are in `server.ts`. */

export function useInvites(enabled = true) {
  return useQuery<Invite[]>({
    queryKey: queryKeys.invites,
    queryFn: ({ client }) => apiOf(client).invites.list(),
    enabled,
    staleTime: 60_000,
  });
}

/** The agent keys of everybody in the workspace whom one may manage. */
export function useAllTokens(enabled = true) {
  return useQuery<ListedApiToken[]>({
    queryKey: queryKeys.tokensAll,
    queryFn: ({ client }) => apiOf(client).tokens.list({ all: true }),
    enabled,
    staleTime: 60_000,
  });
}

export function useCreateInvite() {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: ({ role, idempotencyKey }: { role: UserRole; idempotencyKey?: string }) =>
      apiOf(qc).invites.create(role, { idempotencyKey }),
    onSettled: () => void qc.invalidateQueries({ queryKey: queryKeys.invites }),
  });
}

export function useRevokeInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiOf(qc).invites.revoke(id),
    onSettled: () => void qc.invalidateQueries({ queryKey: queryKeys.invites }),
  });
}

type NewPerson = {
  username: string;
  email: string;
  password: string;
  role: UserRole;
  idempotencyKey?: string;
};

/** Makes an account and puts it in this workspace, which takes a right on the server and one here. */
export function useAddPerson() {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: ({ idempotencyKey, ...input }: NewPerson) =>
      api.server.accounts.create({ ...input, workspace: scopeOf(qc).id }, { idempotencyKey }),
    onSettled: () => refreshAfterUserChange({ onTasks: false }),
  });
}

export function useSetMemberRole() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, role }: { id: string; role: UserRole }) => apiOf(qc).members.setRole(id, role),
    onSettled: () => {
      refreshAfterUserChange({ onTasks: true });
      void qc.invalidateQueries({ queryKey: queryKeys.invites });
    },
  });
}

export function useRemoveMember() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiOf(qc).members.remove(id),
    onSettled: () => {
      refreshAfterUserChange({ onTasks: true });
      void qc.invalidateQueries({ queryKey: queryKeys.invites });
    },
  });
}
