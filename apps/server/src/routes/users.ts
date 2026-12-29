import { accountsDb, type Ctx, type Db, listPeople, ServiceError, withIdempotency } from "@taskboard/core";
import {
  adminSetUserPassword,
  canManageAccount,
  canManageMember,
  changeMemberRole,
  createInvite,
  createResetLink,
  createUser,
  getUser,
  getWorkspaceMember,
  type InviteRecord,
  listOpenInvites,
  listOpenResetLinks,
  listWorkspaceMembers,
  type ResetLinkRecord,
  revokeInvite,
  revokeResetLink,
  rolesManaging,
  type User,
  updateUserAdmin,
  type WorkspaceMember,
  workspaceIdsOf,
} from "@taskboard/platform";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { EventHub, PublishAudience } from "../events";
import { ApiError, type AppEnv, parseBody, parseIdempotencyKey, requireSession } from "../http";
import { log } from "../log";

const roleSchema = z.enum(["owner", "admin", "member"]);

const createUserSchema = z
  .object({
    username: z.string(),
    email: z.string(),
    password: z.string().min(1),
    /** The role in the workspace. */
    role: roleSchema.default("member"),
  })
  .strict();

const updateUserSchema = z
  .object({
    /** The role in the workspace. */
    role: roleSchema.optional(),
    serverRole: roleSchema.optional(),
    disabled: z.boolean().optional(),
    username: z.string().optional(),
    email: z.string().optional(),
  })
  .strict();

const passwordSchema = z.object({ password: z.string().min(1) }).strict();

const linkCreateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("invite"), role: roleSchema }).strict(),
  z.object({ kind: z.literal("reset"), userId: z.string().min(1) }).strict(),
]);

/**
 * A person of the workspace for who manages them there. When the account was made and last used says
 * something about other workspaces, so that is only for who manages accounts on the server.
 */
function memberDto(member: WorkspaceMember, managesAccounts: boolean) {
  const { id, username, email, role, disabledAt, joinedAt } = member;
  const dto = { id, username, disabled: disabledAt !== null, email, role, disabledAt, createdAt: joinedAt };
  if (!managesAccounts) return dto;
  const { createdAt, lastActivityAt, serverRole } = member;
  return { ...dto, createdAt, lastActivityAt, serverRole };
}

type LinkDto = Omit<ResetLinkRecord, "userId"> & {
  kind: "invite" | "reset";
  role: InviteRecord["role"] | null;
  userId: string | null;
};

function inviteDto({ workspaceId: _workspace, usedByUserId: _usedBy, ...invite }: InviteRecord): LinkDto {
  return { ...invite, kind: "invite", userId: null };
}

function resetDto(link: ResetLinkRecord): LinkDto {
  return { ...link, kind: "reset", role: null };
}

function onlyAdmins(): ApiError {
  return new ApiError(403, "forbidden", "Only an admin can do that");
}

/** What the signed-in person may do here: with accounts on the server, and with people in the workspace. */
function rightsOf(c: Context<AppEnv>) {
  const { user } = requireSession(c);
  const ctx = c.get("ctx");
  return {
    ctx,
    actorId: user.id,
    accounts: canManageAccount(user.role, "member"),
    members: canManageMember(ctx.role, "member"),
  };
}

function requireAccountRights(c: Context<AppEnv>) {
  const rights = rightsOf(c);
  if (!rights.accounts) throw onlyAdmins();
  return rights;
}

async function requireMember(ctx: Ctx, id: string): Promise<WorkspaceMember> {
  const member = await getWorkspaceMember(accountsDb(ctx), ctx.workspace.id, id);
  if (!member) throw new ApiError(404, "not_found", "User not found");
  return member;
}

export function userRoutes({ events }: { events: EventHub }) {
  const app = new Hono<AppEnv>();

  function publish(
    ctx: Ctx,
    event: { entity: "user" | "user_link"; id: string; action: string },
    audience: PublishAudience,
  ): void {
    events.publish({ ...event, boardId: null, ...(ctx.origin ? { origin: ctx.origin } : {}) }, audience);
  }

  /** Tells everybody who works with this person, in every workspace they are in. */
  async function publishUser(ctx: Ctx, id: string, action: "created" | "updated"): Promise<void> {
    const workspaceIds = await workspaceIdsOf(accountsDb(ctx), id);
    publish(ctx, { entity: "user", id, action }, { workspaceIds });
  }

  /** Links are only for who could have made them: in the workspace, or on the server for a reset. */
  async function publishLink(ctx: Ctx, link: LinkDto, action: "created" | "revoked"): Promise<void> {
    const event = { entity: "user_link" as const, id: link.id, action };
    if (link.userId === null) {
      const roles = rolesManaging(link.role);
      publish(ctx, event, { workspaceIds: [ctx.workspace.id], roles, sessionsOnly: true });
      return;
    }
    const target = await getUser(accountsDb(ctx), link.userId);
    publish(ctx, event, { serverRoles: rolesManaging(target?.role ?? null), sessionsOnly: true });
  }

  app.get("/users", async (c) => {
    const auth = c.get("auth");
    const ctx = c.get("ctx");
    const people = await listPeople(ctx);
    if (auth.kind !== "session" || !canManageMember(ctx.role, "member")) {
      return c.json(people.map(({ id, username, disabled }) => ({ id, username, disabled })));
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

  app.post("/users", async (c) => {
    const { ctx, actorId } = requireAccountRights(c);
    const idempotencyKey = parseIdempotencyKey(c);
    const input = await parseBody(c, createUserSchema);
    const workspaceId = ctx.workspace.id;
    const create = (db: Db): Promise<User> =>
      createUser(db, { ...input, workspaceId }, { actorId, now: ctx.now() });
    let id: string;
    let created = true;
    if (idempotencyKey === undefined) {
      ({ id } = await create(accountsDb(ctx)));
    } else {
      const outcome = await withIdempotency<{ id: string; created: boolean }>(
        ctx,
        {
          key: idempotencyKey,
          kind: "user",
          // The password is left out on purpose: a replay returns the account as it was first created.
          request: { username: input.username, email: input.email, role: input.role },
        },
        async (txCtx) => ({ id: (await create(accountsDb(txCtx))).id, created: true }),
        async (readCtx, id) =>
          (await getWorkspaceMember(accountsDb(readCtx), workspaceId, id)) ? { id, created: false } : null,
      );
      ({ id, created } = outcome);
    }
    if (created) {
      await publishUser(ctx, id, "created");
      log.info({ component: "auth", userId: id }, "user created");
    }
    return c.json(memberDto(await requireMember(ctx, id), true), 201);
  });

  app.patch("/users/:id", async (c) => {
    const { ctx, actorId, accounts, members } = rightsOf(c);
    if (!accounts && !members) throw onlyAdmins();
    const id = c.req.param("id");
    const { role, serverRole, ...rest } = await parseBody(c, updateUserSchema);
    const account = { ...rest, ...(serverRole === undefined ? {} : { role: serverRole }) };
    const changesAccount = Object.values(account).some((value) => value !== undefined);
    if (changesAccount && !accounts) throw onlyAdmins();
    const before = await requireMember(ctx, id);
    const opts = { now: ctx.now(), actorId };
    await accountsDb(ctx).transaction(async (tx) => {
      const db = tx as unknown as Db;
      if (changesAccount) await updateUserAdmin(db, id, account, opts);
      if (role !== undefined) {
        await changeMemberRole(db, { workspaceId: ctx.workspace.id, userId: id, role }, opts);
      }
    });
    const after = await requireMember(ctx, id);
    const wasDisabled = before.disabledAt !== null;
    const isDisabled = after.disabledAt !== null;
    const roleChanged = before.role !== after.role || before.serverRole !== after.serverRole;
    if (!wasDisabled && isDisabled) {
      events.invalidateUser(id);
      log.info({ component: "auth", userId: id }, "user disabled");
    } else if (wasDisabled && !isDisabled) {
      log.info({ component: "auth", userId: id }, "user enabled");
    }
    if (roleChanged) log.info({ component: "auth", userId: id }, "role changed");
    if (
      roleChanged ||
      wasDisabled !== isDisabled ||
      before.username !== after.username ||
      before.email !== after.email
    ) {
      await publishUser(ctx, id, "updated");
    }
    return c.json(memberDto(after, accounts));
  });

  app.post("/users/:id/password", async (c) => {
    const { ctx, actorId } = requireAccountRights(c);
    const id = c.req.param("id");
    const { password } = await parseBody(c, passwordSchema);
    await requireMember(ctx, id);
    await adminSetUserPassword(accountsDb(ctx), id, password, { actorId, now: ctx.now() });
    events.invalidateSessions(id);
    await publishUser(ctx, id, "updated");
    log.info({ component: "auth", userId: id }, "password reset");
    return c.json(memberDto(await requireMember(ctx, id), true));
  });

  app.post("/users/links", async (c) => {
    const { ctx, actorId, accounts, members } = rightsOf(c);
    const idempotencyKey = parseIdempotencyKey(c);
    const input = await parseBody(c, linkCreateSchema);
    const workspaceId = ctx.workspace.id;
    const opts = { actorId };
    if (!(input.kind === "invite" ? members : accounts)) throw onlyAdmins();
    if (input.kind === "reset") await requireMember(ctx, input.userId);

    type Created = LinkDto & { token: string; replacedId: string | null };
    const create = async (db: Db, replacedId: string | null): Promise<Created> => {
      if (input.kind === "invite") {
        const { token, record } = await createInvite(db, { workspaceId, role: input.role }, ctx.now(), opts);
        return { ...inviteDto(record), token, replacedId };
      }
      const { token, record } = await createResetLink(db, input.userId, ctx.now(), opts);
      return { ...resetDto(record), token, replacedId };
    };
    const outcome =
      idempotencyKey === undefined
        ? await create(accountsDb(ctx), null)
        : // The raw link is never stored, so a retry with the same key revokes the first link and
          // mints a fresh one; only one open link is ever left from a retried request.
          await withIdempotency<Created>(
            ctx,
            {
              key: idempotencyKey,
              kind: "user_link",
              request: input,
              replace: async (txCtx, id) => {
                const db = accountsDb(txCtx);
                const now = ctx.now();
                const old =
                  input.kind === "invite"
                    ? await revokeInvite(db, { workspaceId, id }, now, opts)
                    : await revokeResetLink(db, id, now, opts);
                if (!old || old.expiresAt <= now.toISOString()) {
                  throw new ServiceError("idempotency_gone", "The original request is no longer available");
                }
                return await create(db, old.id);
              },
            },
            (txCtx) => create(accountsDb(txCtx), null),
            async () => null,
          );
    const { token, replacedId, ...link } = outcome;
    if (replacedId) await publishLink(ctx, { ...link, id: replacedId }, "revoked");
    await publishLink(ctx, link, "created");
    log.info({ component: "auth", userId: link.userId }, "link created");
    return c.json({ link, path: `/link#${token}` }, 201);
  });

  app.get("/users/links", async (c) => {
    const { ctx, actorId, accounts, members } = rightsOf(c);
    if (!accounts && !members) throw onlyAdmins();
    const db = accountsDb(ctx);
    const workspaceId = ctx.workspace.id;
    const now = ctx.now();
    const invites = members ? await listOpenInvites(db, { workspaceId }, now, { actorId }) : [];
    const resets = accounts ? await listOpenResetLinks(db, actorId, now) : [];
    // Reset links of people elsewhere on the server do not belong on this workspace's page.
    const here = new Set((await listWorkspaceMembers(db, workspaceId)).map((member) => member.id));
    const links = [
      ...invites.map(inviteDto),
      ...resets.filter((link) => here.has(link.userId)).map(resetDto),
    ];
    return c.json(links.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)));
  });

  app.delete("/users/links/:id", async (c) => {
    const { ctx, actorId, accounts, members } = rightsOf(c);
    if (!accounts && !members) throw onlyAdmins();
    const id = c.req.param("id");
    const db = accountsDb(ctx);
    const now = ctx.now();
    const invite = members
      ? await revokeInvite(db, { workspaceId: ctx.workspace.id, id }, now, { actorId })
      : null;
    const reset = !invite && accounts ? await revokeResetLink(db, id, now, { actorId }) : null;
    const link = invite ? inviteDto(invite) : reset ? resetDto(reset) : null;
    if (!link) throw new ApiError(404, "not_found", "Link not found");
    await publishLink(ctx, link, "revoked");
    log.info({ component: "auth", userId: link.userId }, "link revoked");
    return c.body(null, 204);
  });

  return app;
}
