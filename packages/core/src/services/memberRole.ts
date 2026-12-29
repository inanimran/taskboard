import * as schema from "@taskboard/database/schema";
import type { UserRole } from "@taskboard/platform";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Ctx } from "../ctx";

type RoleReader = Pick<Ctx, "ws">;
type RoleOptions = { includeDisabled?: boolean };

/**
 * The one place core reads roles, which are those of the workspace. Returns null for somebody who is
 * not a member, or for a disabled account unless `includeDisabled` is set (for example a comment's
 * author whose role still counts).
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
    const M = schema.workspaceMembers;
    const rows = await ctx.ws
      .select({ id: M.userId, role: M.role })
      .from(M)
      .innerJoin(schema.users, eq(schema.users.id, M.userId))
      .where(and(inArray(M.userId, ids), opts.includeDisabled ? undefined : isNull(schema.users.disabledAt)));
    for (const row of rows) roles.set(row.id, row.role);
  }
  return single ? (roles.get(userIdOrIds as string) ?? null) : roles;
}
