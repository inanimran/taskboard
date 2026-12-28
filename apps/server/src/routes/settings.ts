import { getSettings, type SettingsPatch, updateSettings } from "@taskboard/core";
import { Hono } from "hono";
import type { EventHub } from "../events";
import { type AppEnv, parseJson, requireSession } from "../http";

export function settingsRoutes({ events }: { events: EventHub }) {
  const app = new Hono<AppEnv>();

  app.get("/settings", async (c) => {
    return c.json(await getSettings(c.get("ctx").db));
  });

  app.patch("/settings", async (c) => {
    const auth = requireSession(c);
    const patch = (await parseJson(c)) as SettingsPatch;
    const ctx = c.get("ctx");
    const before = await getSettings(ctx.db);
    const after = await updateSettings(ctx.db, patch, ctx.now(), {
      userId: auth.user.id,
      role: ctx.role,
    });
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      events.publish({
        entity: "setting",
        id: "settings",
        boardId: null,
        action: "updated",
        ...(ctx.origin ? { origin: ctx.origin } : {}),
      });
    }
    return c.json(after);
  });

  return app;
}
