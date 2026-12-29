import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  Account,
  AdminUser,
  Invite,
  ListedApiToken,
  ResetLink,
  UpdateAccountInput,
  UserRole,
} from "@taskboard/client";
import { api, currentWorkspaceId } from "../client";
import { refreshAfterUserChange } from "../eventEffects";
import { queryKeys } from "../keys";
import type { Me } from "../me";

/** An open link on the People page: into the workspace, or to set a new password. */
export type UserLink = Omit<Invite, "role"> & {
  kind: "invite" | "reset";
  role: UserRole | null;
  userId: string | null;
};
export type NewUserLink = { kind: "invite"; role: UserRole } | { kind: "reset"; userId: string };

const fromInvite = (link: Invite): UserLink => ({ ...link, kind: "invite", userId: null });
const fromReset = (link: ResetLink): UserLink => ({ ...link, kind: "reset", role: null });

/** Whether somebody manages accounts on the server, so password links are theirs to see. */
const managesAccounts = (role: UserRole | undefined) => role === "owner" || role === "admin";

async function listLinks(qc: QueryClient): Promise<UserLink[]> {
  const me = qc.getQueryData<Me | null>(queryKeys.auth)?.user;
  const [invites, resets, people] = await Promise.all([
    api.invites.list(),
    managesAccounts(me?.serverRole) ? api.server.resetLinks.list() : [],
    api.members.list(),
  ]);
  // Those of people in other workspaces have no place on this one's page.
  const here = new Set(people.map((person) => person.id));
  return [...invites.map(fromInvite), ...resets.filter((link) => here.has(link.userId)).map(fromReset)].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt),
  );
}

export function useUserLinks(enabled = true) {
  const qc = useQueryClient();
  return useQuery<UserLink[]>({
    queryKey: queryKeys.userLinks,
    queryFn: () => listLinks(qc),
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

function useRefreshPeople({ onTasks = false } = {}) {
  const qc = useQueryClient();
  return () => refreshAfterUserChange(qc, { onTasks });
}

type NewPerson = {
  username: string;
  email: string;
  password: string;
  role: UserRole;
  idempotencyKey?: string;
};

export function useCreateUser() {
  const refresh = useRefreshPeople();
  return useMutation({
    gcTime: 0,
    mutationFn: async ({ idempotencyKey, role, ...input }: NewPerson): Promise<AdminUser> => {
      const workspace = currentWorkspaceId() ?? undefined;
      const account = await api.server.accounts.create({ ...input, workspace, role }, { idempotencyKey });
      return { ...account, role, joinedAt: account.createdAt };
    },
    onSettled: refresh,
  });
}

/** A role is the workspace's business, everything else that of the account. */
type PersonPatch = { role: UserRole } | Omit<UpdateAccountInput, "serverRole">;

export function useUpdateUser() {
  const refresh = useRefreshPeople({ onTasks: true });
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: PersonPatch }): Promise<AdminUser | Account> =>
      "role" in patch ? api.members.setRole(id, patch.role) : api.server.accounts.update(id, patch),
    onSettled: refresh,
  });
}

export function useSetUserPassword() {
  // A new password also revokes that person's open reset link.
  const refresh = useRefreshPeople();
  return useMutation({
    gcTime: 0,
    mutationFn: ({ id, password }: { id: string; password: string }) =>
      api.server.accounts.setPassword(id, password),
    onSettled: refresh,
  });
}

export function useCreateUserLink() {
  const refresh = useRefreshPeople();
  return useMutation({
    gcTime: 0,
    mutationFn: async ({ idempotencyKey, ...input }: NewUserLink & { idempotencyKey?: string }) =>
      input.kind === "invite"
        ? await api.invites.create(input.role, { idempotencyKey })
        : await api.server.resetLinks.create(input.userId, { idempotencyKey }),
    onSettled: refresh,
  });
}

export function useRevokeUserLink() {
  const refresh = useRefreshPeople();
  return useMutation({
    mutationFn: ({ id, kind }: Pick<UserLink, "id" | "kind">) =>
      kind === "invite" ? api.invites.revoke(id) : api.server.resetLinks.revoke(id),
    onSettled: refresh,
  });
}
