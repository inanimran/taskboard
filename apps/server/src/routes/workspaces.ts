import type { Db } from "@taskboard/core";
import {
  getWorkspaceOf,
  leaveWorkspace,
  listWorkspacesOf,
  renameWorkspace,
  setWorkspaceArchived,
  transferWorkspace,
} from "@taskboard/platform";
import { Hono } from "hono";
import { z } from "zod";
import type { EventHub } from "../events";
import { ApiError, type AppEnv, parseBody, requireSession } from "../http";
import { log } from "../log";
import type { Publisher } from "../publish";

type Deps = { db: Db; now: () => Date; events: EventHub; publish: Publisher };

const renameSchema = z.object({ name: z.string() }).strict();
export const ownerSchema = z.object({ userId: z.string().min(1) }).strict();

/** The workspaces of whoever asks: a person's, or for a key the one it is for. */
export function ownWorkspaceRoutes({ db }: Deps) {
  const app = new Hono<AppEnv>();

  app.get("/workspaces", async (c) => {
    const auth = c.get("auth");
    if (auth.kind === "session") return c.json(await listWorkspacesOf(db, auth.user.id));
    const workspace = await getWorkspaceOf(db, auth.token.userId, auth.token.workspaceId);
    return c.json(workspace ? [workspace] : []);
  });

  return app;
}

/** One workspace itself, below its address. */
export function workspaceRoutes({ db, now, events, publish }: Deps) {
  const app = new Hono<AppEnv>();
  const find = async (userId: string, id: string) => {
    const workspace = await getWorkspaceOf(db, userId, id);
    if (!workspace) throw new ApiError(404, "not_found", "Workspace not found");
    return workspace;
  };

  app.get("/", async (c) => {
    const ctx = c.get("ctx");
    return c.json(await find(ctx.userId ?? "", ctx.workspace.id));
  });

  app.patch("/", async (c) => {
    const { user } = requireSession(c);
    const { id } = c.get("ctx").workspace;
    const { name } = await parseBody(c, renameSchema);
    await renameWorkspace(db, id, name, { actorId: user.id, now: now() });
    await publish.workspace(c, id, "updated");
    return c.json(await find(user.id, id));
  });

  for (const archived of [true, false]) {
    app.post(archived ? "/archive" : "/unarchive", async (c) => {
      const { user } = requireSession(c);
      const { id } = c.get("ctx").workspace;
      await setWorkspaceArchived(db, id, archived, { actorId: user.id, now: now() });
      if (archived) events.invalidateWorkspace(id);
      await publish.workspace(c, id, "updated");
      log.info({ component: "workspaces" }, archived ? "workspace archived" : "workspace brought back");
      return c.json(await find(user.id, id));
    });
  }

  app.post("/owner", async (c) => {
    const { user } = requireSession(c);
    const { id } = c.get("ctx").workspace;
    const { userId } = await parseBody(c, ownerSchema);
    const { ownerId, previousOwnerId } = await transferWorkspace(db, id, userId, {
      actorId: user.id,
      now: now(),
    });
    await publish.newOwner(c, id, { from: previousOwnerId, to: ownerId });
    return c.json(await find(user.id, id));
  });

  app.post("/leave", async (c) => {
    const { user } = requireSession(c);
    const { id } = c.get("ctx").workspace;
    await leaveWorkspace(db, id, { actorId: user.id, now: now() });
    events.invalidateMember(id, user.id);
    publish.member(c, id, user.id);
    await publish.workspace(c, id, "left", [user.id]);
    log.info({ component: "workspaces", userId: user.id }, "person left the workspace");
    return c.body(null, 204);
  });

  return app;
}
