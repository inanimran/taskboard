import type { Db } from "@taskboard/core";
import { getUser, isApiTokenActive, sessionIdOf, validateSession } from "@taskboard/platform";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { type EventHub, isInvalidation, type ServerEvent } from "../events";
import type { AppEnv } from "../http";
import { log } from "../log";

const HEARTBEAT_MS = 25_000;

export function eventRoutes({ hub, db, now }: { hub: EventHub; db: Db; now: () => Date }) {
  const app = new Hono<AppEnv>();

  app.get("/events", (c) => {
    const auth = c.get("auth");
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
        ? (await validateSession(db, streamAuth.sessionToken, now(), { slide: false })) !== null
        : await isApiTokenActive(db, streamAuth.tokenId);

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

      const canReceive = async (
        event: ServerEvent,
        audience: NonNullable<ReturnType<typeof hub.audienceOf>>,
      ) => {
        const entity = "entity" in event ? event.entity : null;
        if (
          streamAuth.kind === "token" &&
          (audience.sessionsOnly || entity === "user_link" || entity === "token")
        ) {
          return false;
        }
        // Most events are for one person; only a stream that may receive it asks the database.
        const named = audience.userIds?.includes(streamAuth.userId) ?? false;
        if (!named && !audience.roles?.length) return false;
        const user = await getUser(db, streamAuth.userId);
        if (!user || user.disabledAt !== null) return false;
        return named || Boolean(audience.roles?.includes(user.role));
      };

      const send = (event: ServerEvent) => {
        if (closed) return;
        const audience = hub.audienceOf(event);
        chain = chain
          .then(async () => {
            if (closed) return;
            if (audience && !(await canReceive(event, audience))) return;
            await stream.writeSSE({ data: JSON.stringify(event) });
          })
          .catch(() => {
            closeStream();
          });
      };

      // Subscribe before the first await so no change between response and first read is lost.
      const unsubscribe = hub.subscribe((event) => {
        if (isInvalidation(event)) {
          const matches =
            event.auth === "all" ||
            (event.auth.kind === "user"
              ? streamAuth.userId === event.auth.userId
              : event.auth.kind === "sessions"
                ? streamAuth.kind === "session" && streamAuth.userId === event.auth.userId
                : event.auth.kind === streamAuth.kind &&
                  (event.auth.kind === "session"
                    ? event.auth.sessionId === streamAuth.sessionId
                    : event.auth.tokenId === streamAuth.tokenId));
          if (matches) closeStream();
          return;
        }
        send(event);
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
