import * as schema from "@taskboard/database/schema";
import type { UserRole } from "@taskboard/platform";
import { eq, inArray } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { chunks } from "./util";

export type NamedPerson = {
  id: string;
  username: string;
  /** Null for somebody who left. */
  role: UserRole | null;
  /** The account is turned off, or they are not in the workspace any more. */
  disabled: boolean;
};

/**
 * The one place that says what people are called here. Members have the name they use now, and somebody
 * who left the one they had then. Nobody else has a name: an id from elsewhere finds nothing.
 */
export async function namesOf(ctx: Ctx, userIds: readonly string[]): Promise<Map<string, NamedPerson>> {
  const M = schema.workspaceMembers;
  const F = schema.workspaceFormerMembers;
  const U = schema.users;
  const out = new Map<string, NamedPerson>();
  for (const chunk of chunks([...new Set(userIds)])) {
    if (!chunk.length) continue;
    const members = await ctx.ws
      .select({ id: M.userId, username: U.username, role: M.role, disabledAt: U.disabledAt })
      .from(M)
      .innerJoin(U, eq(U.id, M.userId))
      .where(inArray(M.userId, chunk));
    for (const { disabledAt, ...member } of members) {
      out.set(member.id, { ...member, disabled: disabledAt !== null });
    }
    const others = chunk.filter((id) => !out.has(id));
    if (!others.length) continue;
    const former = await ctx.ws
      .select({ id: F.userId, username: F.username })
      .from(F)
      .where(inArray(F.userId, others));
    for (const person of former) out.set(person.id, { ...person, role: null, disabled: true });
  }
  return out;
}
