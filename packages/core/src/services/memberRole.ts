import * as schema from "@taskboard/database/schema";
import type { UserRole } from "@taskboard/platform";
import { and, inArray, isNull } from "drizzle-orm";
import type { Ctx } from "../ctx";

type RoleReader = Pick<Ctx, "db">;

/**
 * The one place core reads account roles. Returns null for a missing or disabled account, or for
 * an account without an enabled role.
 */
export async function memberRole(ctx: RoleReader, userId: string): Promise<UserRole | null>;
export async function memberRole(ctx: RoleReader, userIds: readonly string[]): Promise<Map<string, UserRole>>;
export async function memberRole(
  ctx: RoleReader,
  userIdOrIds: string | readonly string[],
): Promise<UserRole | null | Map<string, UserRole>> {
  const single = typeof userIdOrIds === "string";
  const ids: string[] = single ? [userIdOrIds as string] : [...new Set(userIdOrIds as readonly string[])];
  const roles = new Map<string, UserRole>();
  if (ids.length) {
    const rows = await ctx.db
      .select({ id: schema.users.id, role: schema.users.role })
      .from(schema.users)
      .where(and(inArray(schema.users.id, ids), isNull(schema.users.disabledAt)));
    for (const row of rows) roles.set(row.id, row.role);
  }
  return single ? (roles.get(userIdOrIds as string) ?? null) : roles;
}
