import { tokenListQuerySchema } from "@taskboard/core";
import { createApiToken, listApiTokens, revokeApiToken } from "@taskboard/platform";
import { Hono } from "hono";
import { z } from "zod";
import type { EventHub } from "../events";
import { ApiError, type AppEnv, parseBody, parseQuery, requireSession } from "../http";

const tokenCreateSchema = z.object({ name: z.string().trim().min(1).max(100) }).strict();

export function tokenRoutes({ events }: { events: EventHub }) {
  const app = new Hono<AppEnv>();

  app.get("/tokens", async (c) => {
    const auth = requireSession(c);
    const { includeRevoked } = parseQuery(c, tokenListQuerySchema);
    return c.json(await listApiTokens(c.get("ctx").db, auth.user.id, { includeRevoked }));
  });

  app.post("/tokens", async (c) => {
    const auth = requireSession(c);
    const { name } = await parseBody(c, tokenCreateSchema);
    return c.json(await createApiToken(c.get("ctx").db, auth.user.id, name, c.get("ctx").now()), 201);
  });

  app.delete("/tokens/:id", async (c) => {
    const auth = requireSession(c);
    const id = c.req.param("id");
    const revoked = await revokeApiToken(c.get("ctx").db, auth.user.id, id, c.get("ctx").now());
    if (!revoked) throw new ApiError(404, "not_found", "Token not found");
    events.invalidate({ kind: "token", tokenId: id });
    return c.body(null, 204);
  });

  return app;
}
