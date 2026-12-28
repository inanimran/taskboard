import { canManageMember } from "@taskboard/platform";
import type { Ctx } from "../ctx";
import { memberRole } from "./memberRole";
import { isOwnerActor } from "./questions";

export type CommentAuthor = { authorUserId: string | null; authorLabel: string | null };

async function canManageWriter(ctx: Ctx, comment: CommentAuthor): Promise<boolean> {
  if (!isOwnerActor(ctx.actor)) return false;
  if (ctx.userId === null || !comment.authorUserId) return false;
  const actorRole = await memberRole(ctx, ctx.userId);
  const authorRole = await memberRole(ctx, comment.authorUserId, { includeDisabled: true });
  return actorRole !== null && authorRole !== null && canManageMember(actorRole, authorRole);
}

/** Whether the context's actor may delete this comment. The actor must still be enabled. */
export async function canManageComment(ctx: Ctx, comment: CommentAuthor): Promise<boolean> {
  if (ctx.userId === null) return false;
  const actorIsAgent = !isOwnerActor(ctx.actor);
  const ownsComment = actorIsAgent
    ? comment.authorUserId === ctx.userId && comment.authorLabel === ctx.actor
    : comment.authorUserId === ctx.userId;
  if (ownsComment) return (await memberRole(ctx, ctx.userId)) !== null;
  return actorIsAgent ? false : await canManageWriter(ctx, comment);
}

/**
 * Who may restore a trashed comment. If its writer (or their own agent) deleted it, the writer or a
 * manager may restore it; if a manager deleted it, only somebody who may manage the writer can.
 */
export async function canRestoreComment(
  ctx: Ctx,
  comment: CommentAuthor,
  deletedByUserId: string | null,
): Promise<boolean> {
  const deletedByWriter =
    comment.authorUserId !== null && deletedByUserId !== null && deletedByUserId === comment.authorUserId;
  if (deletedByWriter) return await canManageComment(ctx, comment);
  return await canManageWriter(ctx, comment);
}
