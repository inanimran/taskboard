import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CreateUserInput,
  CreateUserLinkInput,
  ListedApiToken,
  UpdateUserInput,
  UserLink,
} from "@taskboard/client";
import { api } from "../client";
import { queryKeys } from "../keys";

export function useUserLinks(enabled = true) {
  return useQuery<UserLink[]>({
    queryKey: queryKeys.userLinks,
    queryFn: () => api.users.links(),
    enabled,
    staleTime: 60_000,
  });
}

export function useAllTokens(enabled = true) {
  return useQuery<ListedApiToken[]>({
    queryKey: queryKeys.tokensAll,
    queryFn: () => api.tokens.list({ all: true }),
    enabled,
    staleTime: 60_000,
  });
}

function useRefreshPeople() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: queryKeys.users });
    void qc.invalidateQueries({ queryKey: queryKeys.userLinks });
    void qc.invalidateQueries({ queryKey: queryKeys.tokens });
  };
}

export function useCreateUser() {
  const refresh = useRefreshPeople();
  return useMutation({
    gcTime: 0,
    mutationFn: ({ idempotencyKey, ...input }: CreateUserInput & { idempotencyKey?: string }) =>
      api.users.create(input, { idempotencyKey }),
    onSettled: refresh,
  });
}

export function useUpdateUser() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: UpdateUserInput }) => api.users.update(id, patch),
    onSettled: refresh,
  });
}

export function useSetUserPassword() {
  return useMutation({
    gcTime: 0,
    mutationFn: ({ id, password }: { id: string; password: string }) => api.users.setPassword(id, password),
  });
}

export function useCreateUserLink() {
  const refresh = useRefreshPeople();
  return useMutation({
    gcTime: 0,
    mutationFn: ({ idempotencyKey, ...input }: CreateUserLinkInput & { idempotencyKey?: string }) =>
      api.users.createLink(input, { idempotencyKey }),
    onSettled: refresh,
  });
}

export function useRevokeUserLink() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: (id: string) => api.users.revokeLink(id),
    onSettled: refresh,
  });
}
