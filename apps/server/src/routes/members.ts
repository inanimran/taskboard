import { accountsDb, type Db, listPeople, ServiceError, withIdempotency } from "@taskboard/core";
import {
  canManageAccount,
  canManageMember,
  changeMemberRole,
  createInvite,
  getWorkspaceMember,
  type InviteRecord,
  listOpenInvites,
  listWorkspaceMembers,
  removeWorkspaceMember,
  revokeInvite,
  rolesManaging,
  type WorkspaceMember,
} from "@taskboard/platform";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { EventHub } from "../events";
import { ApiError, type AppEnv, parseBody, parseIdempotencyKey, requireSession } from "../http";
import { log } from "../log";
import type { Publisher } from "../publish";

const roleSchema = z.object({ role: z.enum(["owner", "admin", "member"]) }).strict();

/**
 * A person of the workspace for who manages them there. When the account was made and last used says
 * something about other workspaces, so that is only for who manages accounts on the server.
 */
function memberDto(member: WorkspaceMember, managesAccounts: boolean) {
  const { id, username, email, role, disabledAt, joinedAt } = member;
  const dto = { id, username, disabled: disabledAt !== null, email, role, disabledAt, joinedAt };
  if (!managesAccounts) return dto;
  const { createdAt, lastActivityAt, serverRole } = member;
  return { ...dto, createdAt, lastActivityAt, serverRole };
}

function inviteDto({ workspaceId: _workspace, usedByUserId: _usedBy, ...invite }: InviteRecord) {
  return invite;
}

/** The people of a workspace and the links into it. */
export function memberRoutes({ events, publish }: { events: EventHub; publish: Publisher }) {
  const app = new Hono<AppEnv>();

  /** What the signed-in person needs to change people here; the services check their role. */
  const acting = (c: Context<AppEnv>) => {
    const { user } = requireSession(c);
    const ctx = c.get("ctx");
    if (!canManageMember(ctx.role, "member")) {
      throw new ApiError(403, "forbidden", "Only an admin can do that");
    }
    const managesAccounts = canManageAccount(user.role, "member");
    return {
      ctx,
      db: accountsDb(ctx),
      workspaceId: ctx.workspace.id,
      opts: { actorId: user.id, now: ctx.now() },
      managesAccounts,
    };
  };

  const publishLink = (
    c: Context<AppEnv>,
    link: Pick<InviteRecord, "id" | "role">,
    action: "created" | "revoked",
  ): void =>
    events.publish(
      { entity: "user_link", id: link.id, boardId: null, action, ...publish.origin(c) },
      { workspaceIds: [c.get("ctx").workspace.id], roles: rolesManaging(link.role), sessionsOnly: true },
    );

  app.get("/members", async (c) => {
    const auth = c.get("auth");
    const ctx = c.get("ctx");
    const people = await listPeople(ctx);
    if (auth.kind !== "session" || !canManageMember(ctx.role, "member")) {
      return c.json(
        people.map(({ id, username, disabled, former }) => ({
          id,
          username,
          disabled,
          ...(former ? { former } : {}),
        })),
      );
    }
    const members = await listWorkspaceMembers(accountsDb(ctx), ctx.workspace.id);
    const managesAccounts = canManageAccount(auth.user.role, "member");
    const openTasks = new Map(people.map((person) => [person.id, person.openTasks]));
    return c.json([
      ...members.map((member) => ({
        ...memberDto(member, managesAccounts),
        openTasks: openTasks.get(member.id) ?? 0,
      })),
      ...people
        .filter((person) => person.former)
        .map(({ id, username, disabled, former, openTasks }) => ({
          id,
          username,
          disabled,
          former,
          openTasks,
        })),
    ]);
  });

  app.patch("/members/:id", async (c) => {
    const { db, workspaceId, opts, managesAccounts } = acting(c);
    const userId = c.req.param("id");
    const { role } = await parseBody(c, roleSchema);
    const { changed } = await changeMemberRole(db, { workspaceId, userId, role }, opts);
    if (changed) {
      publish.member(c, workspaceId, userId);
      await publish.workspace(c, workspaceId, "updated", [userId]);
      log.info({ component: "workspaces", userId }, "role changed");
    }
    const member = await getWorkspaceMember(db, workspaceId, userId);
    if (!member) throw new ApiError(404, "not_found", "That person is not in this workspace");
    return c.json(memberDto(member, managesAccounts));
  });

  app.delete("/members/:id", async (c) => {
    const { db, workspaceId, opts } = acting(c);
    const userId = c.req.param("id");
    await removeWorkspaceMember(db, { workspaceId, userId }, opts);
    events.invalidateMember(workspaceId, userId);
    publish.member(c, workspaceId, userId);
    await publish.workspace(c, workspaceId, "left", [userId]);
    log.info({ component: "workspaces", userId }, "person removed from the workspace");
    return c.body(null, 204);
  });

  app.get("/invites", async (c) => {
    const { ctx, db, workspaceId, opts } = acting(c);
    return c.json((await listOpenInvites(db, { workspaceId }, ctx.now(), opts)).map(inviteDto));
  });

  app.post("/invites", async (c) => {
    const { ctx, workspaceId, opts } = acting(c);
    const idempotencyKey = parseIdempotencyKey(c);
    const { role } = await parseBody(c, roleSchema);
    const now = ctx.now();
    const make = async (db: Db, replacedId: string | null) => {
      const { token, record } = await createInvite(db, { workspaceId, role }, now, opts);
      return { ...inviteDto(record), token, replacedId };
    };
    const outcome =
      idempotencyKey === undefined
        ? await make(accountsDb(ctx), null)
        : // The raw link is never stored, so a retry with the same key revokes the first link and
          // makes a fresh one; only one open link is ever left from a retried request.
          await withIdempotency(
            ctx,
            {
              key: idempotencyKey,
              kind: "invite",
              request: { role },
              replace: async (txCtx, id) => {
                const db = accountsDb(txCtx);
                const old = await revokeInvite(db, { workspaceId, id }, now, opts);
                if (!old || old.expiresAt <= now.toISOString()) {
                  throw new ServiceError("idempotency_gone", "The original request is no longer available");
                }
                return await make(db, old.id);
              },
            },
            (txCtx) => make(accountsDb(txCtx), null),
            async () => null,
          );
    const { token, replacedId, ...link } = outcome;
    if (replacedId) publishLink(c, { id: replacedId, role: link.role }, "revoked");
    publishLink(c, link, "created");
    log.info({ component: "workspaces" }, "link created");
    return c.json({ link, path: `/link#${token}` }, 201);
  });

  app.delete("/invites/:id", async (c) => {
    const { ctx, db, workspaceId, opts } = acting(c);
    const link = await revokeInvite(db, { workspaceId, id: c.req.param("id") }, ctx.now(), opts);
    if (!link) throw new ApiError(404, "not_found", "Link not found");
    publishLink(c, link, "revoked");
    log.info({ component: "workspaces" }, "link revoked");
    return c.body(null, 204);
  });

  return app;
}
