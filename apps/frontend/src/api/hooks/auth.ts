import { useMutation, useQuery } from "@tanstack/react-query";
import type { SetupAccountInput, SetupStatus, UserListItem, UserRole } from "@taskboard/client";
import { isMultiUser } from "../../lib/assigning";
import {
  api,
  currentMe,
  holdRequests,
  isApiError,
  markSigningOut,
  queryClient,
  releaseRequests,
  signOutLocally,
  unmarkSigningOut,
} from "../client";

import { refreshAfterUserChange } from "../eventEffects";
import { queryKeys } from "../keys";
import type { Me } from "../me";
import { meQuery } from "../queries";
import { apiOf } from "../scope";

/** Everything of the server is asked for again: it may be somebody else's by now. */
export function signInLocally(answer: Me): void {
  queryClient.setQueryData<Me>(queryKeys.auth, answer);
  void queryClient.invalidateQueries({
    predicate: ({ queryKey }) => queryKey[0] !== queryKeys.auth[0],
  });
}

export function useMe() {
  return useQuery(meQuery, queryClient);
}

/** One's role on the server. It gives no right inside a workspace, where `useWorkspaceRole` counts. */
export function useServerRole(): UserRole | null {
  return useMe().data?.user?.serverRole ?? null;
}

export function useUsers(enabled = true) {
  return useQuery<UserListItem[]>({
    queryKey: queryKeys.users,
    queryFn: ({ client }) => apiOf(client).members.list(),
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
  return useQuery(
    {
      queryKey: queryKeys.setup,
      queryFn: () => api.auth.setupStatus(),
      enabled,
      retry: false,
    },
    queryClient,
  );
}

export function useSetupAccount() {
  return useMutation(
    {
      gcTime: 0,
      meta: { ignoreUnauthorized: true },
      mutationFn: (input: SetupAccountInput) => api.auth.setup(input),
      onSuccess: (res) => {
        queryClient.setQueryData<SetupStatus>(queryKeys.setup, { needed: false });
        signInLocally(res);
      },
      onError: (error) => {
        if (isApiError(error) && error.code === "setup_done") {
          queryClient.setQueryData<SetupStatus>(queryKeys.setup, { needed: false });
        }
      },
    },
    queryClient,
  );
}

export function useLogin() {
  return useMutation(
    {
      gcTime: 0,
      meta: { ignoreUnauthorized: true },
      mutationFn: ({ username, password }: { username: string; password: string }) =>
        api.auth.login(username, password),
      onSuccess: (res) => {
        signInLocally(res);
      },
    },
    queryClient,
  );
}

export function useChangePassword() {
  return useMutation(
    {
      gcTime: 0,
      // A wrong current password is a 401, which must not sign this browser out.
      meta: { ignoreUnauthorized: true },
      mutationFn: ({ current, next }: { current: string; next: string }) =>
        api.auth.changePassword(current, next),
      onSuccess: (res) => {
        queryClient.setQueryData<Me>(queryKeys.auth, res);
        refreshAfterUserChange({ onTasks: false });
      },
    },
    queryClient,
  );
}

export function useChangeUsername() {
  return useMutation(
    {
      gcTime: 0,
      meta: { ignoreUnauthorized: true },
      mutationFn: ({ current, username }: { current: string; username: string }) =>
        api.auth.changeUsername({ current, username }),
      onSuccess: (res) => {
        queryClient.setQueryData<Me>(queryKeys.auth, res);
        refreshAfterUserChange({ onTasks: true });
      },
    },
    queryClient,
  );
}

export function useChangeEmail() {
  return useMutation(
    {
      gcTime: 0,
      meta: { ignoreUnauthorized: true },
      mutationFn: ({ current, email }: { current: string; email: string }) =>
        api.auth.changeEmail({ current, email }),
      onSuccess: (res) => {
        queryClient.setQueryData<Me>(queryKeys.auth, res);
        refreshAfterUserChange({ onTasks: false });
      },
    },
    queryClient,
  );
}

export function useLogout() {
  return useMutation(
    {
      // The page is still up while the session goes, and would ask for things only to be refused.
      onMutate: () => {
        holdRequests();
        markSigningOut();
      },
      mutationFn: () => api.auth.logout(),
      onSuccess: () => signOutLocally(true),
      onError: () => {
        // Unless it failed because the session was over already.
        if (!currentMe()) return;
        releaseRequests();
        unmarkSigningOut();
      },
    },
    queryClient,
  );
}
