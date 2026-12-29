import type { Db } from "@taskboard/database";

export type AccountInitOptions = {
  /** The person's chosen time zone; null/undefined means the shared one. */
  timezone?: string | null;
  /** True for the first setup, when a chosen zone may become the shared one. */
  firstShared?: boolean;
};

/** `workspaceId` is null for an account that is in no workspace yet. */
export type NewAccount = { userId: string; workspaceId: string | null };

export type AccountInitializer = (
  db: Db,
  account: NewAccount,
  now: Date,
  opts: AccountInitOptions,
) => Promise<void>;

let initializer: AccountInitializer | null = null;

/** Lets the server wire account state creation (owned by core) into platform account writes. */
export function configureAccountInit(next: AccountInitializer | null): void {
  initializer = next;
}

/** Runs the configured account initializer, if any, inside the caller's transaction. */
export async function initializePlatformAccount(
  db: Db,
  account: NewAccount,
  now: Date,
  opts: AccountInitOptions,
): Promise<void> {
  if (initializer) await initializer(db, account, now, opts);
}
