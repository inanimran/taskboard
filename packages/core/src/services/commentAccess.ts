import { canManageMember, type UserRole } from "@taskboard/platform";
import type { Ctx } from "../ctx";
import { memberRole } from "./memberRole";
import { isHumanActor } from "./questions";

export type CommentAuthor = { authorUserId: string | null; authorLabel: string | null };

type Roles = { actor: UserRole | null; writers: Map<string, UserRole> };

/** The roles the rules below need: the actor's while enabled, and each writer's even when turned off. */
async function rolesFor(ctx: Ctx, comments: readonly CommentAuthor[]): Promise<Roles> {
  if (ctx.userId === null) return { actor: null, writers: new Map() };
  const writerIds = comments.flatMap((comment) => comment.authorUserId ?? []);
  return {
    actor: await memberRole(ctx, ctx.userId),
    writers: await memberRole(ctx, writerIds, { includeDisabled: true }),
  };
}

function managesWriter(ctx: Ctx, comment: CommentAuthor, { actor, writers }: Roles): boolean {
  if (!isHumanActor(ctx.actor) || !comment.authorUserId) return false;
  // The comments of somebody who left are up to whoever manages members.
  return canManageMember(actor, writers.get(comment.authorUserId) ?? "member");
}

function managesComment(ctx: Ctx, comment: CommentAuthor, roles: Roles): boolean {
  if (ctx.userId === null) return false;
  const actorIsAgent = !isHumanActor(ctx.actor);
  const ownsComment = actorIsAgent
    ? comment.authorUserId === ctx.userId && comment.authorLabel === ctx.actor
    : comment.authorUserId === ctx.userId;
  if (ownsComment) return roles.actor !== null;
  return managesWriter(ctx, comment, roles);
}

/** Whether the context's actor may delete this comment. The actor must still be enabled. */
export async function canManageComment(ctx: Ctx, comment: CommentAuthor): Promise<boolean> {
  return managesComment(ctx, comment, await rolesFor(ctx, [comment]));
}

/**
 * Who may restore a trashed comment. If its writer (or their own agent) deleted it, the writer or a
 * manager may restore it; if a manager deleted it, only somebody who may manage the writer can.
 */
export async function restorableComments<T extends CommentAuthor & { deletedByUserId: string | null }>(
  ctx: Ctx,
  comments: readonly T[],
): Promise<Set<T>> {
  if (!comments.length) return new Set();
  const roles = await rolesFor(ctx, comments);
  return new Set(
    comments.filter((comment) =>
      comment.authorUserId !== null && comment.deletedByUserId === comment.authorUserId
        ? managesComment(ctx, comment, roles)
        : managesWriter(ctx, comment, roles),
    ),
  );
}
