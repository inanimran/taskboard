import { queryKeys } from "./keys";

/**
 * Account events only touch the account directory and this account's own data. They must not
 * refresh boards, tasks, activity or the trash.
 */
export function accountEventQueryKeys(entity: string): readonly (readonly unknown[])[] | null {
  if (entity === "user") return [queryKeys.users, queryKeys.auth, queryKeys.tokens];
  if (entity === "user_link") return [queryKeys.users];
  if (entity === "token") return [queryKeys.tokens];
  return null;
}
