import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MeResponse } from "@taskboard/client";
import { api, signOutLocally } from "../client";
import { queryKeys } from "../keys";
import { meQuery } from "../queries";

export function useMe() {
  return useQuery(meQuery);
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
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
    // A wrong current password is a 401, which must not sign this browser out.
    meta: { ignoreUnauthorized: true },
    mutationFn: ({ current, next }: { current: string; next: string }) =>
      api.auth.changePassword(current, next),
    onSuccess: (res) => {
      qc.setQueryData<MeResponse>(queryKeys.auth, { user: res.user, token: null });
    },
  });
}

export function useLogout() {
  return useMutation({
    mutationFn: () => api.auth.logout(),
    onSuccess: () => signOutLocally(true),
  });
}
