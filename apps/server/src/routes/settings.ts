import {
  type Db,
  getOwnSettings,
  getSettings,
  ownSettingsPatchSchema,
  type SettingsPatch,
  updateOwnSettings,
  updateSettings,
} from "@taskboard/core";
import { Hono } from "hono";
import type { EventHub } from "../events";
import { type AppEnv, parseBody, parseJson, requireSession } from "../http";
import type { Publisher } from "../publish";

type Deps = { db: Db; now: () => Date; events: EventHub; publish: Publisher };

/** A person's own time zone and time format, the same in every workspace. A key may read its owner's. */
export function ownSettingsRoutes({ db, now, events, publish }: Deps) {
  const app = new Hono<AppEnv>();

  app.get("/settings", async (c) => {
    const auth = c.get("auth");
    return c.json(await getOwnSettings(db, auth.kind === "session" ? auth.user.id : auth.token.userId));
  });

  app.patch("/settings", async (c) => {
    const { user } = requireSession(c);
    const patch = await parseBody(c, ownSettingsPatchSchema);
    const before = await getOwnSettings(db, user.id);
    const after = await updateOwnSettings(db, user.id, patch, now());
    if (before.timezone !== after.timezone || before.timeFormat !== after.timeFormat) {
      // "updated" is the broad one: with another time zone, days and due dates change everywhere.
      const action = before.timezone !== after.timezone ? "updated" : "timeFormat";
      events.publish(
        { entity: "setting", id: "personal", boardId: null, action, ...publish.origin(c) },
        { userIds: [user.id], sessionsOnly: true },
      );
    }
    return c.json(after);
  });

  return app;
}

/** Settings of one workspace: a person's default board there, and the ones shared by everybody. */
export function workspaceSettingsRoutes({ events }: Pick<Deps, "events">) {
  const app = new Hono<AppEnv>();

  app.get("/settings", async (c) => c.json(await getSettings(c.get("ctx"))));

  app.patch("/settings", async (c) => {
    const { user } = requireSession(c);
    const patch = (await parseJson(c)) as SettingsPatch;
    const ctx = c.get("ctx");
    const before = await getSettings(ctx);
    const after = await updateSettings(ctx, patch);
    const origin = ctx.origin ? { origin: ctx.origin } : {};
    const workspaceIds = [ctx.workspace.id];
    if (before.personal.defaultBoardId !== after.personal.defaultBoardId) {
      events.publish(
        { entity: "setting", id: "personal", boardId: null, action: "defaultBoard", ...origin },
        { workspaceIds, userIds: [user.id], sessionsOnly: true },
      );
    }
    if (JSON.stringify(before.shared) !== JSON.stringify(after.shared)) {
      events.publish(
        { entity: "setting", id: "shared", boardId: null, action: "updated", ...origin },
        { workspaceIds },
      );
    }
    return c.json(after);
  });

  return app;
}
