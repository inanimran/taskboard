import { accountsDb, tokenListQuerySchema } from "@taskboard/core";
import {
  createApiToken,
  listAllApiTokens,
  listApiTokens,
  revokeAnyApiToken,
  rolesManaging,
} from "@taskboard/platform";
import { Hono } from "hono";
import { z } from "zod";
import type { EventHub } from "../events";
import { ApiError, type AppEnv, parseBody, parseQuery, requireSession } from "../http";
import { log } from "../log";

const tokenCreateSchema = z.object({ name: z.string().trim().min(1).max(100) }).strict();

export function tokenRoutes({ events }: { events: EventHub }) {
  const app = new Hono<AppEnv>();

  app.get("/tokens", async (c) => {
    const auth = requireSession(c);
    const { includeRevoked, all } = parseQuery(c, tokenListQuerySchema);
    const ctx = c.get("ctx");
    const db = accountsDb(ctx);
    const workspaceId = ctx.workspace.id;
    return c.json(
      all
        ? await listAllApiTokens(db, { actorId: auth.user.id, workspaceId }, { includeRevoked })
        : await listApiTokens(db, { userId: auth.user.id, workspaceId }, { includeRevoked }),
    );
  });

  app.post("/tokens", async (c) => {
    const auth = requireSession(c);
    const { name } = await parseBody(c, tokenCreateSchema);
    const ctx = c.get("ctx");
    const created = await createApiToken(
      accountsDb(ctx),
      { userId: auth.user.id, workspaceId: ctx.workspace.id },
      name,
      ctx.now(),
    );
    events.publish(
      {
        entity: "token",
        id: created.record.id,
        boardId: null,
        action: "created",
        ...(ctx.origin ? { origin: ctx.origin } : {}),
      },
      {
        workspaceIds: [ctx.workspace.id],
        roles: rolesManaging(ctx.role),
        userIds: [auth.user.id],
        sessionsOnly: true,
      },
    );
    log.info({ component: "auth", userId: auth.user.id }, "token created");
    return c.json(created, 201);
  });

  app.delete("/tokens/:id", async (c) => {
    const auth = requireSession(c);
    const id = c.req.param("id");
    const ctx = c.get("ctx");
    const { revoked, ownerId, ownerRole } = await revokeAnyApiToken(
      accountsDb(ctx),
      { actorId: auth.user.id, workspaceId: ctx.workspace.id, id },
      ctx.now(),
    );
    if (!revoked) throw new ApiError(404, "not_found", "Token not found");
    const keyOwnerId = ownerId ?? auth.user.id;
    events.invalidate({ kind: "token", tokenId: id, userId: keyOwnerId });
    events.publish(
      {
        entity: "token",
        id,
        boardId: null,
        action: "revoked",
        ...(ctx.origin ? { origin: ctx.origin } : {}),
      },
      {
        workspaceIds: [ctx.workspace.id],
        roles: rolesManaging(ownerRole),
        userIds: [keyOwnerId],
        sessionsOnly: true,
      },
    );
    log.info({ component: "auth", userId: keyOwnerId }, "token revoked");
    return c.body(null, 204);
  });

  return app;
}
