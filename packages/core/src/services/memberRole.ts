import * as schema from "@taskboard/database/schema";
import type { UserRole } from "@taskboard/platform";
import { and, inArray, isNull } from "drizzle-orm";
import type { Ctx } from "../ctx";

type RoleReader = Pick<Ctx, "db">;
type RoleOptions = { includeDisabled?: boolean };

/**
 * The one place core reads account roles. Returns null for a missing account, or for a disabled
 * account unless `includeDisabled` is set (for example a comment's author whose role still counts).
 */
export async function memberRole(
  ctx: RoleReader,
  userId: string,
  opts?: RoleOptions,
): Promise<UserRole | null>;
export async function memberRole(
  ctx: RoleReader,
  userIds: readonly string[],
  opts?: RoleOptions,
): Promise<Map<string, UserRole>>;
export async function memberRole(
  ctx: RoleReader,
  userIdOrIds: string | readonly string[],
  opts: RoleOptions = {},
): Promise<UserRole | null | Map<string, UserRole>> {
  const single = typeof userIdOrIds === "string";
  const ids: string[] = single ? [userIdOrIds as string] : [...new Set(userIdOrIds as readonly string[])];
  const roles = new Map<string, UserRole>();
  if (ids.length) {
    const where = opts.includeDisabled
      ? inArray(schema.users.id, ids)
      : and(inArray(schema.users.id, ids), isNull(schema.users.disabledAt));
    const rows = await ctx.db
      .select({ id: schema.users.id, role: schema.users.role })
      .from(schema.users)
      .where(where);
    for (const row of rows) roles.set(row.id, row.role);
  }
  return single ? (roles.get(userIdOrIds as string) ?? null) : roles;
}
