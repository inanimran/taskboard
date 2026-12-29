import { getSettings, type SettingsPatch, updateSettings } from "@taskboard/core";
import { Hono } from "hono";
import type { EventHub } from "../events";
import { type AppEnv, parseJson, requireSession } from "../http";

export function settingsRoutes({ events }: { events: EventHub }) {
  const app = new Hono<AppEnv>();

  app.get("/settings", async (c) => {
    return c.json(await getSettings(c.get("ctx")));
  });

  app.patch("/settings", async (c) => {
    const auth = requireSession(c);
    const patch = (await parseJson(c)) as SettingsPatch;
    const ctx = c.get("ctx");
    const before = await getSettings(ctx);
    const after = await updateSettings(ctx, patch);
    const origin = ctx.origin ? { origin: ctx.origin } : {};
    if (JSON.stringify(before.personal) !== JSON.stringify(after.personal)) {
      const audience = { userIds: [auth.user.id], sessionsOnly: true };
      const publishPersonal = (action: string, only: { workspaceIds?: string[] } = {}) =>
        events.publish(
          { entity: "setting", id: "personal", boardId: null, action, ...origin },
          { ...audience, ...only },
        );
      const timezoneChanged = before.personal.timezone !== after.personal.timezone;
      if (timezoneChanged || before.personal.timeFormat !== after.personal.timeFormat) {
        // "updated" is the broad personal event inherited from the first personal settings release.
        if (timezoneChanged) publishPersonal("updated");
        else publishPersonal("timeFormat");
      }
      if (before.personal.defaultBoardId !== after.personal.defaultBoardId) {
        publishPersonal("defaultBoard", { workspaceIds: [ctx.workspace.id] });
      }
    }
    if (JSON.stringify(before.shared) !== JSON.stringify(after.shared)) {
      events.publish(
        { entity: "setting", id: "shared", boardId: null, action: "updated", ...origin },
        { workspaceIds: [ctx.workspace.id] },
      );
    }
    return c.json(after);
  });

  return app;
}
