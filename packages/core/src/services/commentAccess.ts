import { canManageMember } from "@taskboard/platform";
import type { Ctx } from "../ctx";
import { memberRole } from "./memberRole";
import { isOwnerActor } from "./questions";

export type CommentAuthor = { authorUserId: string | null; authorLabel: string | null };

/** Whether the context's actor may delete or restore this comment. */
export async function canManageComment(ctx: Ctx, comment: CommentAuthor): Promise<boolean> {
  const actorIsAgent = !isOwnerActor(ctx.actor);
  if (actorIsAgent) return comment.authorUserId === ctx.userId && comment.authorLabel === ctx.actor;
  if (ctx.userId !== null && comment.authorUserId === ctx.userId) return true;
  if (ctx.userId === null || !comment.authorUserId) return false;
  const roles = await memberRole(ctx, [ctx.userId, comment.authorUserId]);
  const actorRole = roles.get(ctx.userId) ?? null;
  const authorRole = roles.get(comment.authorUserId) ?? null;
  return actorRole !== null && authorRole !== null && canManageMember(actorRole, authorRole);
}
