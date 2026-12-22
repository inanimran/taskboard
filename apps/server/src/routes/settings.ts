import { getSettings, type SettingsPatch, updateSettings } from "@taskboard/core";
import { Hono } from "hono";
import type { EventHub } from "../events";
import { type AppEnv, parseJson, requireSession } from "../http";

export function settingsRoutes({ events }: { events: EventHub }) {
  const app = new Hono<AppEnv>();

  app.get("/settings", (c) => {
    return c.json(getSettings(c.get("ctx").db));
  });

  app.patch("/settings", async (c) => {
    requireSession(c);
    const patch = (await parseJson(c)) as SettingsPatch;
    const ctx = c.get("ctx");
    const before = getSettings(ctx.db);
    const after = updateSettings(ctx.db, patch, ctx.now());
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
