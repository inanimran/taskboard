import type { Db } from "@taskboard/core";
import { memberIdsOf, rolesManaging, workspaceIdsOf } from "@taskboard/platform";
import type { Context } from "hono";
import { parseClientId } from "./auth";
import type { EventHub } from "./events";
import type { AppEnv } from "./http";
import { log } from "./log";

/** Whoever manages accounts on the server; they see lists of all accounts and workspaces. */
const SERVER_MANAGERS = { serverRoles: rolesManaging("member"), sessionsOnly: true };

/** Tells people about accounts and workspaces. Core announces everything about tasks itself. */
export function createPublisher({ db, events }: { db: Db; events: EventHub }) {
  const origin = (c: Context<AppEnv>) => {
    const id = parseClientId(c.req.header("x-taskboard-client"));
    return id ? { origin: id } : {};
  };
  const publisher = {
    origin,

    /** An account is new or changed: for everybody who works with this person, and themselves. */
    async user(c: Context<AppEnv>, id: string, action: "created" | "updated"): Promise<void> {
      events.publish(
        { entity: "user", id, boardId: null, action, ...origin(c) },
        { workspaceIds: await workspaceIdsOf(db, id) },
        { userIds: [id], sessionsOnly: true },
        SERVER_MANAGERS,
      );
    },

    /** Somebody joined, left or has another role: for everybody in that workspace. */
    member(c: Context<AppEnv>, workspaceId: string, id: string): void {
      events.publish(
        { entity: "user", id, boardId: null, action: "updated", ...origin(c) },
        { workspaceIds: [workspaceId] },
      );
    },

    /**
     * Something about a person's own place in a workspace, or for `updated` also its name, address or
     * whether it is archived. `owner` is a new owner. It reaches them on a stream of any workspace, so one stream is enough.
     */
    async workspace(
      c: Context<AppEnv>,
      id: string,
      action: "joined" | "left" | "owner" | "updated",
      userIds?: readonly string[],
    ): Promise<void> {
      events.publish(
        { entity: "workspace", id, boardId: null, action, ...origin(c) },
        { userIds: userIds ?? (await memberIdsOf(db, id)), sessionsOnly: true },
        SERVER_MANAGERS,
      );
    },

    /** A workspace was handed over. Everybody in it hears so, and the log says who did it. */
    async newOwner(
      c: Context<AppEnv>,
      workspaceId: string,
      { from, to }: { from: string; to: string },
    ): Promise<void> {
      for (const person of [from, to]) publisher.member(c, workspaceId, person);
      await publisher.workspace(c, workspaceId, "owner");
      const fields = { component: "workspaces", workspaceId, fromUserId: from, toUserId: to };
      log.info(fields, "workspace has a new owner");
    },
  };
  return publisher;
}

export type Publisher = ReturnType<typeof createPublisher>;
