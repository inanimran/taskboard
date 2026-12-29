import * as schema from "@taskboard/database/schema";
import type { UserRole } from "@taskboard/platform";
import { eq, inArray } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { openTaskCountsByAssignee } from "./queries";

/** Somebody tasks here can be or are assigned to. */
export type Person = {
  id: string;
  username: string;
  /** Cannot be given tasks: turned off, or no longer in the workspace. */
  disabled: boolean;
  /** Left the workspace and still has open tasks in it; then `role` is null. */
  former: boolean;
  role: UserRole | null;
  /** Open tasks assigned to them. */
  openTasks: number;
};

/**
 * The people of the workspace by username, with those who left while tasks of theirs are still open,
 * so these can be found and given to somebody else.
 */
export async function listPeople(ctx: Ctx): Promise<Person[]> {
  const M = schema.workspaceMembers;
  const U = schema.users;
  const members = await ctx.ws
    .select({ id: U.id, username: U.username, disabledAt: U.disabledAt, role: M.role })
    .from(M)
    .innerJoin(U, eq(U.id, M.userId));
  const counts = await openTaskCountsByAssignee(ctx);
  const known = new Set(members.map((member) => member.id));
  const formerIds = [...counts.keys()].filter((id) => !known.has(id));
  const former = formerIds.length
    ? await ctx.server.select({ id: U.id, username: U.username }).from(U).where(inArray(U.id, formerIds))
    : [];
  const people: Person[] = [
    ...members.map(({ id, username, disabledAt, role }) => ({
      id,
      username,
      disabled: disabledAt !== null,
      former: false,
      role,
      openTasks: counts.get(id) ?? 0,
    })),
    ...former.map(({ id, username }) => ({
      id,
      username,
      disabled: true,
      former: true,
      role: null,
      openTasks: counts.get(id) ?? 0,
    })),
  ];
  return people.sort((a, b) => a.username.localeCompare(b.username));
}
