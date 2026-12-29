import type { Db } from "@taskboard/core";
import {
  adminSetUserPassword,
  canManageAccount,
  changeWorkspaceAddress,
  createResetLink,
  createUser,
  createWorkspace,
  getAccount,
  getUser,
  listAccounts,
  listOpenResetLinks,
  listOwnerCandidates,
  listServerWorkspaces,
  listWorkspacesOf,
  onceOnServer,
  type ResetLinkRecord,
  revokeResetLink,
  rolesManaging,
  transferWorkspace,
  type UserWithActivity,
  updateUserAdmin,
} from "@taskboard/platform";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { EventHub } from "../events";
import { ApiError, type AppEnv, parseBody, parseIdempotencyKey, requireSession } from "../http";
import { log } from "../log";
import type { Publisher } from "../publish";
import { ownerSchema } from "./workspaces";

type Deps = { db: Db; now: () => Date; events: EventHub; publish: Publisher };

const roleSchema = z.enum(["owner", "admin", "member"]);

const accountCreateSchema = z
  .object({
    username: z.string(),
    email: z.string(),
    password: z.string().min(1),
    serverRole: roleSchema.default("member"),
    /** Where the person works, by address or id, and as what. Without it they are in no workspace yet. */
    workspace: z.string().min(1).optional(),
    role: roleSchema.default("member"),
  })
  .strict();

const accountUpdateSchema = z
  .object({
    serverRole: roleSchema.optional(),
    disabled: z.boolean().optional(),
    username: z.string().optional(),
    email: z.string().optional(),
  })
  .strict();

const passwordSchema = z.object({ password: z.string().min(1) }).strict();
const resetLinkSchema = z.object({ userId: z.string().min(1) }).strict();
const addressSchema = z.object({ slug: z.string() }).strict();
const workspaceCreateSchema = z
  .object({ name: z.string(), slug: z.string(), ownerId: z.string().min(1).optional() })
  .strict();

function accountDto({ role, disabledAt, ...account }: UserWithActivity) {
  return { ...account, serverRole: role, disabled: disabledAt !== null, disabledAt };
}

/** What the server's owner and admins do: accounts, password links, and which workspaces there are. */
export function serverRoutes({ db, now, events, publish }: Deps) {
  const app = new Hono<AppEnv>();

  /** The acting person's id. Everybody else learns nothing here, not even whether an id exists. */
  const manager = (c: Context<AppEnv>): string => {
    const { user } = requireSession(c);
    if (canManageAccount(user.role, "member")) return user.id;
    throw new ApiError(403, "forbidden", "Only the server's owner or an admin can do that");
  };

  const accountOr404 = async (id: string) => {
    const account = await getAccount(db, id);
    if (!account) throw new ApiError(404, "not_found", "User not found");
    return account;
  };

  /** One of the actor's own workspaces; they learn nothing about others. */
  const ownWorkspaceId = async (actorId: string, ref: string): Promise<string> => {
    const mine = await listWorkspacesOf(db, actorId);
    const found = mine.find(({ id }) => id === ref) ?? mine.find(({ slug }) => slug === ref.toLowerCase());
    if (!found) throw new ApiError(404, "not_found", "Workspace not found");
    return found.id;
  };

  const publishLink = async (
    c: Context<AppEnv>,
    { id, userId }: Pick<ResetLinkRecord, "id" | "userId">,
    action: string,
  ): Promise<void> => {
    const target = await getUser(db, userId);
    events.publish(
      { entity: "user_link", id, boardId: null, action, ...publish.origin(c) },
      { serverRoles: rolesManaging(target?.role ?? null), sessionsOnly: true },
    );
  };

  app.get("/server/accounts", async (c) => {
    return c.json((await listAccounts(db, manager(c))).map(accountDto));
  });

  app.post("/server/accounts", async (c) => {
    const actorId = manager(c);
    const key = parseIdempotencyKey(c);
    const input = await parseBody(c, accountCreateSchema);
    let created = false;
    // The password is left out on purpose: a replay returns the account as it was first created.
    const { password, workspace, role, ...account } = input;
    const request = { ...account, workspace, role };
    const { id } = await onceOnServer<{ id: string }>(
      db,
      { userId: actorId, key, kind: "account", request, now: now() },
      async (db) => {
        created = true;
        const place =
          workspace === undefined
            ? {}
            : { workspace: { id: await ownWorkspaceId(actorId, workspace), role } };
        return await createUser(db, { ...account, password, ...place }, { actorId, now: now() });
      },
      getAccount,
    );
    if (created) {
      await publish.user(c, id, "created");
      log.info({ component: "auth", userId: id }, "user created");
    }
    return c.json(accountDto(await accountOr404(id)), 201);
  });

  app.patch("/server/accounts/:id", async (c) => {
    const actorId = manager(c);
    const id = c.req.param("id");
    const { serverRole, ...patch } = await parseBody(c, accountUpdateSchema);
    const before = await accountOr404(id);
    await updateUserAdmin(
      db,
      id,
      { ...patch, ...(serverRole === undefined ? {} : { role: serverRole }) },
      { actorId, now: now() },
    );
    const after = await accountOr404(id);
    const [wasOff, isOff] = [before.disabledAt !== null, after.disabledAt !== null];
    if (!wasOff && isOff) events.invalidateUser(id);
    if (wasOff !== isOff)
      log.info({ component: "auth", userId: id }, isOff ? "user disabled" : "user enabled");
    if (before.role !== after.role) log.info({ component: "auth", userId: id }, "role changed");
    if (
      wasOff !== isOff ||
      before.role !== after.role ||
      before.username !== after.username ||
      before.email !== after.email
    ) {
      await publish.user(c, id, "updated");
    }
    return c.json(accountDto(after));
  });

  app.post("/server/accounts/:id/password", async (c) => {
    const actorId = manager(c);
    const id = c.req.param("id");
    const { password } = await parseBody(c, passwordSchema);
    await accountOr404(id);
    await adminSetUserPassword(db, id, password, { actorId, now: now() });
    events.invalidateSessions(id);
    await publish.user(c, id, "updated");
    log.info({ component: "auth", userId: id }, "password reset");
    return c.json(accountDto(await accountOr404(id)));
  });

  app.get("/server/reset-links", async (c) => {
    return c.json(await listOpenResetLinks(db, manager(c), now()));
  });

  app.post("/server/reset-links", async (c) => {
    const actorId = manager(c);
    const key = parseIdempotencyKey(c);
    const { userId } = await parseBody(c, resetLinkSchema);
    let replaced: string | null = null;
    const make = async (db: Db) => {
      const { token, record } = await createResetLink(db, userId, now(), { actorId });
      return { ...record, token };
    };
    // The raw link is never stored, so a retry with the same key revokes the first link and makes a
    // fresh one; only one open link is ever left from a retried request.
    const { token, ...link } = await onceOnServer(
      db,
      { userId: actorId, key, kind: "reset_link", request: { userId }, now: now() },
      make,
      async (db, id) => {
        const old = await revokeResetLink(db, id, now(), { actorId });
        if (!old || old.expiresAt <= now().toISOString()) return null;
        replaced = old.id;
        return await make(db);
      },
    );
    if (replaced) await publishLink(c, { id: replaced, userId }, "revoked");
    await publishLink(c, link, "created");
    log.info({ component: "auth", userId }, "link created");
    return c.json({ link, path: `/link#${token}` }, 201);
  });

  app.delete("/server/reset-links/:id", async (c) => {
    const actorId = manager(c);
    const link = await revokeResetLink(db, c.req.param("id"), now(), { actorId });
    if (!link) throw new ApiError(404, "not_found", "Link not found");
    await publishLink(c, link, "revoked");
    log.info({ component: "auth", userId: link.userId }, "link revoked");
    return c.body(null, 204);
  });

  app.get("/server/workspaces", async (c) => {
    return c.json(await listServerWorkspaces(db, manager(c)));
  });

  const workspaceOr404 = async (actorId: string, id: string) => {
    const workspace = (await listServerWorkspaces(db, actorId)).find((item) => item.id === id);
    if (!workspace) throw new ApiError(404, "not_found", "Workspace not found");
    return workspace;
  };

  app.post("/server/workspaces", async (c) => {
    const actorId = manager(c);
    const key = parseIdempotencyKey(c);
    const input = await parseBody(c, workspaceCreateSchema);
    let created = false;
    const { id } = await onceOnServer<{ id: string }>(
      db,
      { userId: actorId, key, kind: "workspace", request: input, now: now() },
      async (db) => {
        created = true;
        return await createWorkspace(db, input, { actorId, now: now() });
      },
      async (_db, id) => ({ id }),
    );
    if (created) {
      await publish.workspace(c, id, "joined");
      log.info({ component: "workspaces" }, "workspace created");
    }
    return c.json(await workspaceOr404(actorId, id), 201);
  });

  app.patch("/server/workspaces/:id", async (c) => {
    const actorId = manager(c);
    const id = c.req.param("id");
    const { slug } = await parseBody(c, addressSchema);
    await changeWorkspaceAddress(db, id, slug, { actorId, now: now() });
    await publish.workspace(c, id, "updated");
    log.info({ component: "workspaces" }, "workspace address changed");
    return c.json(await workspaceOr404(actorId, id));
  });

  app.get("/server/workspaces/:id/owner-candidates", async (c) => {
    return c.json(await listOwnerCandidates(db, c.req.param("id"), { actorId: manager(c), now: now() }));
  });

  app.post("/server/workspaces/:id/owner", async (c) => {
    const actorId = manager(c);
    const id = c.req.param("id");
    const { userId } = await parseBody(c, ownerSchema);
    const { ownerId, previousOwnerId } = await transferWorkspace(db, id, userId, { actorId, now: now() });
    await publish.newOwner(c, id, { from: previousOwnerId, to: ownerId });
    return c.json(await workspaceOr404(actorId, id));
  });

  return app;
}
