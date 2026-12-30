import type { Db } from "@taskboard/core";
import { activeRoleIn, getUser, isApiTokenActive, sessionIdOf, validateSession } from "@taskboard/platform";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import {
  type EventHub,
  type InvalidationEvent,
  isInvalidation,
  type PublishAudience,
  type ServerEvent,
} from "../events";
import type { AppEnv } from "../http";
import { log } from "../log";

const HEARTBEAT_MS = 25_000;

export function eventRoutes({ hub, db, now }: { hub: EventHub; db: Db; now: () => Date }) {
  const app = new Hono<AppEnv>();

  app.get("/events", (c) => {
    const auth = c.get("auth");
    const workspaceId = c.get("ctx").workspace.id;
    const streamAuth =
      auth.kind === "session"
        ? {
            kind: "session" as const,
            sessionId: sessionIdOf(auth.sessionToken),
            userId: auth.user.id,
            sessionToken: auth.sessionToken,
          }
        : { kind: "token" as const, tokenId: auth.token.id, userId: auth.token.userId };
    const stillValid = async () =>
      streamAuth.kind === "session"
        ? (await validateSession(db, streamAuth.sessionToken, now(), { slide: false })) !== null &&
          (await activeRoleIn(db, workspaceId, streamAuth.userId)) !== null
        : await isApiTokenActive(db, { workspaceId, id: streamAuth.tokenId });

    const isFor = ({ auth }: InvalidationEvent): boolean => {
      if (auth === "all") return true;
      if (auth.kind === "workspace") return auth.workspaceId === workspaceId;
      if (auth.kind === "session") {
        return streamAuth.kind === "session" && auth.sessionId === streamAuth.sessionId;
      }
      if (auth.kind === "token") return streamAuth.kind === "token" && auth.tokenId === streamAuth.tokenId;
      if (auth.userId !== streamAuth.userId) return false;
      if (auth.kind === "member") return auth.workspaceId === workspaceId;
      return auth.kind === "user" || streamAuth.kind === "session";
    };

    return streamSSE(c, async (stream) => {
      let closed = false;
      let checking = false;
      let resolveDone: (() => void) | null = null;
      const closeStream = () => {
        if (closed) return;
        closed = true;
        resolveDone?.();
      };
      let chain: Promise<unknown> = stream.write(": connected\n\n").catch(() => {
        closeStream();
      });

      const canReceive = async (event: ServerEvent): Promise<boolean> => {
        const entity = "entity" in event ? event.entity : null;
        const isToken = streamAuth.kind === "token";
        if (isToken && (entity === "user_link" || entity === "token")) return false;
        const possible = hub.audiencesOf(event).filter((audience) => {
          if (isToken && audience.sessionsOnly) return false;
          if (audience.workspaceIds && !audience.workspaceIds.includes(workspaceId)) return false;
          return audience.workspaceIds !== undefined || audience.userIds || audience.serverRoles;
        });
        const isNamed = ({ userIds }: PublishAudience) => userIds?.includes(streamAuth.userId) ?? false;
        const isOpen = ({ roles, serverRoles, userIds }: PublishAudience) =>
          !roles && !serverRoles && !userIds;
        if (possible.some(isOpen)) return true;
        // Most events are for one person; only a stream that may receive it asks the database.
        const hopeful = possible.filter(
          (audience) => isNamed(audience) || audience.roles?.length || audience.serverRoles?.length,
        );
        if (!hopeful.length) return false;
        const role = await activeRoleIn(db, workspaceId, streamAuth.userId);
        if (role === null) return false;
        if (hopeful.some((audience) => isNamed(audience) || audience.roles?.includes(role))) return true;
        if (!hopeful.some((audience) => audience.serverRoles?.length)) return false;
        const serverRole = (await getUser(db, streamAuth.userId))?.role ?? "member";
        return hopeful.some((audience) => audience.serverRoles?.includes(serverRole));
      };

      const send = (event: ServerEvent) => {
        if (closed) return;
        chain = chain
          .then(async () => {
            if (closed) return;
            if (!(await canReceive(event))) return;
            await stream.writeSSE({ data: JSON.stringify(event) });
          })
          .catch(() => {
            closeStream();
          });
      };

      // Subscribe before the first await so no change between response and first read is lost.
      const unsubscribe = hub.subscribe((event) => {
        if (isInvalidation(event)) {
          if (isFor(event)) closeStream();
          return;
        }
        send(event);
      });

      // Somebody removed since the sign-in check got no invalidation here, so look once more. Events
      // wait in the chain behind this.
      chain = chain
        .then(async () => {
          if (!closed && !(await stillValid())) closeStream();
        })
        .catch(() => {
          closeStream();
        });

      const heartbeat = setInterval(() => {
        if (closed || checking) return;
        checking = true;
        void (async () => {
          try {
            const valid = await stillValid();
            if (closed) return;
            if (!valid) {
              closeStream();
              return;
            }
            chain = chain
              .then(() => stream.write(": heartbeat\n\n"))
              .catch(() => {
                closeStream();
              });
          } catch (err) {
            log.warn({ component: "events", err }, "session check failed");
          } finally {
            checking = false;
          }
        })();
      }, HEARTBEAT_MS);
      heartbeat.unref?.();

      const onAbort = () => closeStream();
      c.req.raw.signal.addEventListener("abort", onAbort, { once: true });

      try {
        await new Promise<void>((resolve) => {
          resolveDone = resolve;
          stream.onAbort(() => resolve());
          if (closed) resolve();
        });
        await chain.catch(() => {});
      } finally {
        clearInterval(heartbeat);
        unsubscribe();
        c.req.raw.signal.removeEventListener("abort", onAbort);
      }
    });
  });

  return app;
}
