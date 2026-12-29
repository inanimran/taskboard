import { type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { Ctx } from "../ctx";

/** The first of these accounts that is enabled and in the workspace, else the workspace's owner. */
function firstActiveMemberSql(ctx: Ctx, candidates: (PgColumn | SQL)[]): SQL<string | null> {
  const workspaceId = ctx.workspace.id;
  const active = candidates.map(
    (userId) => sql`(
      select m.user_id from workspace_members m join users u on u.id = m.user_id
      where m.workspace_id = ${workspaceId} and m.user_id = ${userId} and u.disabled_at is null
    )`,
  );
  const owner = sql`(select m.user_id from workspace_members m where m.workspace_id = ${workspaceId} and m.role = 'owner')`;
  return sql<string | null>`coalesce(${sql.join([...active, owner], sql`, `)})`;
}

/**
 * The one recipient of a task's reminder: the assignee, else the creator. Shared by Home, the sidebar
 * count, confirming and live delivery.
 */
export function reminderRecipientSql(
  ctx: Ctx,
  task: { assigneeId: PgColumn | SQL; createdByUserId: PgColumn | SQL },
): SQL<string | null> {
  return firstActiveMemberSql(ctx, [task.assigneeId, task.createdByUserId]);
}

/**
 * The one recipient of a question: the task's assignee, else the author, which for an agent is its
 * owner. Shared by Home, the sidebar count and the needsYou filter.
 */
export function questionRecipientSql(
  ctx: Ctx,
  question: { assigneeId: PgColumn | SQL; authorUserId: PgColumn | SQL },
): SQL<string | null> {
  return firstActiveMemberSql(ctx, [question.assigneeId, question.authorUserId]);
}
