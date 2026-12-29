import { accountsDb, openTaskCountsByAssignee, ServiceError, withIdempotency } from "@taskboard/core";
import {
  adminSetUserPassword,
  canManageAccount,
  createUser,
  createUserLink,
  getUser,
  getUserWithActivity,
  listOpenUserLinks,
  listUsers,
  listUsersWithActivity,
  revokeUserLink,
  rolesManaging,
  type User,
  type UserLinkRecord,
  type UserRole,
  type UserWithActivity,
  updateUserAdmin,
} from "@taskboard/platform";
import { Hono } from "hono";
import { z } from "zod";
import type { EventHub } from "../events";
import { ApiError, type AppEnv, parseBody, parseIdempotencyKey, requireSession } from "../http";
import { log } from "../log";

const createUserSchema = z
  .object({
    username: z.string(),
    email: z.string(),
    password: z.string().min(1),
    role: z.enum(["owner", "admin", "member"]).default("member"),
  })
  .strict();

const updateUserSchema = z
  .object({
    role: z.enum(["owner", "admin", "member"]).optional(),
    disabled: z.boolean().optional(),
    username: z.string().optional(),
    email: z.string().optional(),
  })
  .strict();

const passwordSchema = z.object({ password: z.string().min(1) }).strict();

const linkCreateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("invite"), role: z.enum(["owner", "admin", "member"]) }).strict(),
  z.object({ kind: z.literal("reset"), userId: z.string().min(1) }).strict(),
]);

function publicUser(user: User) {
  return { id: user.id, username: user.username, disabled: user.disabledAt !== null };
}

function adminUser(user: UserWithActivity) {
  return {
    ...publicUser(user),
    email: user.email,
    role: user.role,
    disabledAt: user.disabledAt,
    createdAt: user.createdAt,
    lastActivityAt: user.lastActivityAt,
  };
}

async function adminDtoFor(db: Parameters<typeof getUserWithActivity>[0], id: string) {
  const found = await getUserWithActivity(db, id);
  if (!found) throw new ApiError(404, "not_found", "User not found");
  return adminUser(found);
}

function linkAudience(role: UserRole | null) {
  return { roles: rolesManaging(role), sessionsOnly: true };
}

function assertCanManageRole(actorRole: UserRole, targetRole: UserRole): void {
  if (canManageAccount(actorRole, targetRole)) return;
  const message =
    targetRole === "owner"
      ? "The owner role can't be given"
      : targetRole === "admin"
        ? "Only the owner can do that"
        : "Only an admin can do that";
  throw new ApiError(403, "forbidden", message);
}

async function linkAudienceFor(
  db: Parameters<typeof getUser>[0],
  link: Pick<UserLinkRecord, "kind" | "role" | "userId">,
) {
  const role =
    link.kind === "invite"
      ? link.role
      : link.userId
        ? ((await getUser(db, link.userId))?.role ?? null)
        : null;
  return linkAudience(role);
}

export function userRoutes({ events }: { events: EventHub }) {
  const app = new Hono<AppEnv>();

  app.get("/users", async (c) => {
    const auth = c.get("auth");
    const ctx = c.get("ctx");
    const db = accountsDb(ctx);
    if (
      auth.kind === "session" &&
      auth.user.disabledAt === null &&
      canManageAccount(auth.user.role, "member")
    ) {
      const [users, counts] = await Promise.all([listUsersWithActivity(db), openTaskCountsByAssignee(ctx)]);
      return c.json(users.map((user) => ({ ...adminUser(user), openTasks: counts.get(user.id) ?? 0 })));
    }
    const users = await listUsers(db);
    return c.json(users.map(publicUser));
  });

  app.post("/users", async (c) => {
    const auth = requireSession(c);
    const idempotencyKey = parseIdempotencyKey(c);
    const input = await parseBody(c, createUserSchema);
    const ctx = c.get("ctx");
    assertCanManageRole(auth.user.role, input.role);
    if (idempotencyKey === undefined) {
      const user = await createUser(accountsDb(ctx), input, { actorId: auth.user.id });
      events.publish({
        entity: "user",
        id: user.id,
        boardId: null,
        action: "created",
        ...(ctx.origin ? { origin: ctx.origin } : {}),
      });
      log.info({ component: "auth", userId: user.id }, "user created");
      return c.json(adminUser({ ...user, lastActivityAt: null }), 201);
    }
    const outcome = await withIdempotency<UserWithActivity & { created: boolean }>(
      ctx,
      {
        key: idempotencyKey,
        kind: "user",
        // The password is left out on purpose: a replay returns the account as it was first created.
        request: { username: input.username, email: input.email, role: input.role },
      },
      async (txCtx) => {
        const user = await createUser(accountsDb(txCtx), input, { actorId: auth.user.id });
        return { ...user, lastActivityAt: null, created: true };
      },
      async (readCtx, id) => {
        const found = await getUserWithActivity(accountsDb(readCtx), id);
        return found ? { ...found, created: false } : null;
      },
    );
    const { created, ...user } = outcome;
    if (created) {
      events.publish({
        entity: "user",
        id: user.id,
        boardId: null,
        action: "created",
        ...(ctx.origin ? { origin: ctx.origin } : {}),
      });
      log.info({ component: "auth", userId: user.id }, "user created");
    }
    return c.json(adminUser(user), 201);
  });

  app.patch("/users/:id", async (c) => {
    const auth = requireSession(c);
    if (!canManageAccount(auth.user.role, "member")) {
      throw new ApiError(403, "forbidden", "Only an admin can do that");
    }
    const id = c.req.param("id");
    const ctx = c.get("ctx");
    const patch = await parseBody(c, updateUserSchema);
    const before = await getUser(accountsDb(ctx), id);
    if (!before) throw new ApiError(404, "not_found", "User not found");
    const user = await updateUserAdmin(accountsDb(ctx), id, patch, { now: ctx.now(), actorId: auth.user.id });
    const wasDisabled = before.disabledAt !== null;
    const isDisabled = user.disabledAt !== null;
    const changed =
      before.username !== user.username ||
      before.email !== user.email ||
      before.role !== user.role ||
      wasDisabled !== isDisabled;
    if (changed) {
      events.publish({
        entity: "user",
        id: user.id,
        boardId: null,
        action: "updated",
        ...(ctx.origin ? { origin: ctx.origin } : {}),
      });
    }
    if (!wasDisabled && isDisabled) {
      events.invalidateUser(user.id);
      log.info({ component: "auth", userId: user.id }, "user disabled");
    } else if (wasDisabled && !isDisabled) {
      log.info({ component: "auth", userId: user.id }, "user enabled");
    }
    if (before.role !== user.role) {
      log.info({ component: "auth", userId: user.id }, "role changed");
    }
    return c.json(await adminDtoFor(accountsDb(ctx), user.id));
  });

  app.post("/users/:id/password", async (c) => {
    const auth = requireSession(c);
    if (!canManageAccount(auth.user.role, "member")) {
      throw new ApiError(403, "forbidden", "Only an admin can do that");
    }
    const id = c.req.param("id");
    const ctx = c.get("ctx");
    const { password } = await parseBody(c, passwordSchema);
    const existing = await getUser(accountsDb(ctx), id);
    if (!existing) throw new ApiError(404, "not_found", "User not found");
    const user = await adminSetUserPassword(accountsDb(ctx), id, password, {
      actorId: auth.user.id,
      now: ctx.now(),
    });
    events.invalidateSessions(user.id);
    events.publish({
      entity: "user",
      id: user.id,
      boardId: null,
      action: "updated",
      ...(ctx.origin ? { origin: ctx.origin } : {}),
    });
    log.info({ component: "auth", userId: id }, "password reset");
    return c.json(await adminDtoFor(accountsDb(ctx), user.id));
  });

  app.post("/users/links", async (c) => {
    const auth = requireSession(c);
    const idempotencyKey = parseIdempotencyKey(c);
    const ctx = c.get("ctx");
    const input = await parseBody(c, linkCreateSchema);
    if (input.kind === "invite") {
      assertCanManageRole(auth.user.role, input.role);
    } else {
      const target = await getUser(accountsDb(ctx), input.userId);
      if (!target) throw new ApiError(404, "not_found", "user not found");
      assertCanManageRole(auth.user.role, target.role);
    }
    type LinkOutcome = UserLinkRecord & { token: string; replacedId: string | null };
    let outcome: LinkOutcome;
    if (idempotencyKey === undefined) {
      const { token, record } = await createUserLink(accountsDb(ctx), input, ctx.now(), {
        actorId: auth.user.id,
      });
      outcome = { ...record, token, replacedId: null };
    } else {
      // The raw link is never stored, so a retry with the same key revokes the first link and
      // mints a fresh one; only one open link is ever left from a retried request.
      outcome = await withIdempotency(
        ctx,
        {
          key: idempotencyKey,
          kind: "user_link",
          request: input,
          replace: async (txCtx, previousId) => {
            const now = ctx.now();
            const old = await revokeUserLink(accountsDb(txCtx), previousId, now, {
              actorId: auth.user.id,
            });
            if (!old || old.expiresAt <= now.toISOString()) {
              throw new ServiceError("idempotency_gone", "The original request is no longer available");
            }
            const created = await createUserLink(accountsDb(txCtx), input, now, {
              actorId: auth.user.id,
            });
            return { ...created.record, token: created.token, replacedId: old.id };
          },
        },
        async (txCtx) => {
          const created = await createUserLink(accountsDb(txCtx), input, ctx.now(), {
            actorId: auth.user.id,
          });
          return { ...created.record, token: created.token, replacedId: null as string | null };
        },
        async () => null,
      );
    }
    const { token, replacedId, ...record } = outcome;
    if (replacedId) {
      events.publish(
        {
          entity: "user_link",
          id: replacedId,
          boardId: null,
          action: "revoked",
          ...(ctx.origin ? { origin: ctx.origin } : {}),
        },
        await linkAudienceFor(accountsDb(ctx), record),
      );
    }
    events.publish(
      {
        entity: "user_link",
        id: record.id,
        boardId: null,
        action: "created",
        ...(ctx.origin ? { origin: ctx.origin } : {}),
      },
      await linkAudienceFor(accountsDb(ctx), record),
    );
    log.info({ component: "auth", userId: record.userId }, "link created");
    return c.json({ link: record, path: `/link#${token}` }, 201);
  });

  app.get("/users/links", async (c) => {
    const auth = requireSession(c);
    const ctx = c.get("ctx");
    return c.json(await listOpenUserLinks(accountsDb(ctx), auth.user.id, ctx.now()));
  });

  app.delete("/users/links/:id", async (c) => {
    const auth = requireSession(c);
    const ctx = c.get("ctx");
    const id = c.req.param("id");
    const link = await revokeUserLink(accountsDb(ctx), id, ctx.now(), {
      actorId: auth.user.id,
    });
    if (!link) throw new ApiError(404, "not_found", "Link not found");
    const targetRole =
      link.kind === "invite"
        ? link.role
        : link.userId
          ? ((await getUser(accountsDb(ctx), link.userId))?.role ?? null)
          : null;
    events.publish(
      {
        entity: "user_link",
        id,
        boardId: null,
        action: "revoked",
        ...(ctx.origin ? { origin: ctx.origin } : {}),
      },
      linkAudience(targetRole),
    );
    log.info({ component: "auth", userId: link.userId }, "link revoked");
    return c.body(null, 204);
  });

  return app;
}
