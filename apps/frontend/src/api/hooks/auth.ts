import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MeResponse, SetupAccountInput, SetupStatus, UserListItem } from "@taskboard/client";
import { isMultiUser } from "../../lib/assigning";
import { api, isApiError, signOutLocally } from "../client";
import { refreshAfterUserChange } from "../eventEffects";
import { queryKeys } from "../keys";
import { meQuery } from "../queries";

export function useMe() {
  return useQuery(meQuery);
}

export function useUsers(enabled = true) {
  return useQuery<UserListItem[]>({
    queryKey: queryKeys.users,
    queryFn: () => api.users.list(),
    enabled,
    staleTime: 60_000,
  });
}

/** More than one account exists, counting turned-off ones. Every assignee control keys off this. */
export function useMultiUser(): boolean {
  const { data } = useUsers();
  return isMultiUser(data);
}

export function useSetupStatus(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.setup,
    queryFn: () => api.auth.setupStatus(),
    enabled,
    retry: false,
  });
}

export function useSetupAccount() {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    meta: { ignoreUnauthorized: true },
    mutationFn: (input: SetupAccountInput) => api.auth.setup(input),
    onSuccess: (res) => {
      qc.setQueryData<MeResponse>(queryKeys.auth, { user: res.user, token: null });
      qc.setQueryData<SetupStatus>(queryKeys.setup, { needed: false });
      void qc.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== queryKeys.auth[0] });
    },
    onError: (error) => {
      if (isApiError(error) && error.code === "setup_done") {
        qc.setQueryData<SetupStatus>(queryKeys.setup, { needed: false });
      }
    },
  });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    meta: { ignoreUnauthorized: true },
    mutationFn: ({ username, password }: { username: string; password: string }) =>
      api.auth.login(username, password),
    onSuccess: (res) => {
      qc.setQueryData<MeResponse>(queryKeys.auth, { user: res.user, token: null });
      void qc.invalidateQueries({ predicate: ({ queryKey }) => queryKey[0] !== queryKeys.auth[0] });
    },
  });
}

export function useChangePassword() {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    // A wrong current password is a 401, which must not sign this browser out.
    meta: { ignoreUnauthorized: true },
    mutationFn: ({ current, next }: { current: string; next: string }) =>
      api.auth.changePassword(current, next),
    onSuccess: (res) => {
      qc.setQueryData<MeResponse>(queryKeys.auth, { user: res.user, token: null });
      refreshAfterUserChange(qc, { onTasks: false });
    },
  });
}

export function useChangeUsername() {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    meta: { ignoreUnauthorized: true },
    mutationFn: ({ current, username }: { current: string; username: string }) =>
      api.auth.changeUsername({ current, username }),
    onSuccess: (res) => {
      qc.setQueryData<MeResponse>(queryKeys.auth, (prev) => ({
        user: res.user,
        token: prev?.token ?? null,
      }));
      refreshAfterUserChange(qc, { onTasks: true });
    },
  });
}

export function useChangeEmail() {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    meta: { ignoreUnauthorized: true },
    mutationFn: ({ current, email }: { current: string; email: string }) =>
      api.auth.changeEmail({ current, email }),
    onSuccess: (res) => {
      qc.setQueryData<MeResponse>(queryKeys.auth, (prev) => ({
        user: res.user,
        token: prev?.token ?? null,
      }));
      refreshAfterUserChange(qc, { onTasks: false });
    },
  });
}

export function useLogout() {
  return useMutation({
    mutationFn: () => api.auth.logout(),
    onSuccess: () => signOutLocally(true),
  });
}
