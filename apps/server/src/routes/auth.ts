import {
  createSession,
  type Db,
  deleteSession,
  type LoginThrottle,
  type LoginThrottleStatus,
  sessionIdOf,
  setUserCredentials,
  verifyLogin,
} from "@taskboard/core";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { clearSessionCookie, setSessionCookie } from "../auth";
import type { EventHub } from "../events";
import { type AppEnv, errorBody, parseBody, requireSession } from "../http";
import { clientIp } from "../ip";

const loginSchema = z
  .object({
    username: z.string().trim().min(1),
    password: z.string().min(1),
  })
  .strict();

const passwordSchema = z
  .object({
    current: z.string().min(1),
    next: z.string().min(8, "New password must be at least 8 characters"),
  })
  .strict();

type AuthRouteDeps = {
  db: Db;
  now: () => Date;
  throttle: LoginThrottle;
  usernameThrottle: LoginThrottle;
  secureCookies: boolean;
  trustProxy: number;
  events: EventHub;
};

export function authRoutes({
  db,
  now,
  throttle,
  usernameThrottle,
  secureCookies,
  trustProxy,
  events,
}: AuthRouteDeps) {
  const app = new Hono<AppEnv>();

  function throttleReply(c: Context<AppEnv>, status: LoginThrottleStatus): Response {
    const retryAfterSeconds = Math.max(1, Math.ceil(status.retryAfterMs / 1000));
    c.header("Retry-After", String(retryAfterSeconds));
    return c.json(
      errorBody({
        status: 429,
        code: "throttled",
        message: `Too many failed login attempts. Try again in ${retryAfterSeconds} seconds.`,
        details: { retryAfterSeconds },
      }),
      429,
    );
  }

  app.post("/auth/login", async (c) => {
    if (c.req.header("x-taskboard") !== "1") {
      return c.json(
        errorBody({ status: 403, code: "csrf_failed", message: "Missing X-Taskboard header" }),
        403,
      );
    }

    const ip = clientIp(c, trustProxy);
    const at = now();
    // Check the IP before reading the body so a throttled caller cannot force parsing.
    const ipStatus = throttle.check(ip, at);
    if (!ipStatus.allowed) return throttleReply(c, ipStatus);

    const { username, password } = await parseBody(c, loginSchema);
    const userKey = `user:${username.trim().toLowerCase()}`;
    const ipNow = throttle.check(ip, at);
    if (!ipNow.allowed) return throttleReply(c, ipNow);
    const userNow = usernameThrottle.check(userKey, at);
    if (!userNow.allowed) return throttleReply(c, userNow);

    // Reserve both attempts before the async password check so parallel guesses cannot exceed the
    // limits: the attempt is counted now and cleared on success.
    throttle.reserve(ip, at);
    usernameThrottle.reserve(userKey, at);

    const user = await verifyLogin(db, username, password);
    if (!user) {
      return c.json(
        errorBody({ status: 401, code: "invalid_credentials", message: "Invalid username or password" }),
        401,
      );
    }
    throttle.succeed(ip);
    usernameThrottle.succeed(userKey);

    const sessionToken = createSession(db, user.id, { now: at });
    setSessionCookie(c, sessionToken, { secureCookies, trustProxy });
    return c.json({ user });
  });

  app.post("/auth/password", async (c) => {
    const auth = requireSession(c);
    const ip = clientIp(c, trustProxy);
    const at = now();
    const ipStatus = throttle.check(ip, at);
    if (!ipStatus.allowed) return throttleReply(c, ipStatus);

    const { current, next } = await parseBody(c, passwordSchema);
    const userKey = `user:${auth.user.username.trim().toLowerCase()}`;
    const ipNow = throttle.check(ip, at);
    if (!ipNow.allowed) return throttleReply(c, ipNow);
    const userNow = usernameThrottle.check(userKey, at);
    if (!userNow.allowed) return throttleReply(c, userNow);

    throttle.reserve(ip, at);
    usernameThrottle.reserve(userKey, at);

    const verified = await verifyLogin(db, auth.user.username, current);
    if (!verified) {
      return c.json(
        errorBody({
          status: 401,
          code: "invalid_credentials",
          message: "Current password is incorrect",
        }),
        401,
      );
    }
    throttle.succeed(ip);
    usernameThrottle.succeed(userKey);

    await setUserCredentials(db, { password: next });
    const sessionToken = createSession(db, auth.user.id, { now: at });
    setSessionCookie(c, sessionToken, { secureCookies, trustProxy });
    // Every old session is gone; close their open streams too. API tokens stay valid.
    events.closeAll();
    return c.json({ user: auth.user });
  });

  app.post("/auth/logout", (c) => {
    const auth = c.get("auth");
    if (auth.kind === "session") {
      deleteSession(db, auth.sessionToken);
      events.invalidate({ kind: "session", sessionId: sessionIdOf(auth.sessionToken) });
    }
    clearSessionCookie(c, { secureCookies, trustProxy });
    return c.body(null, 204);
  });

  app.get("/auth/me", (c) => {
    const auth = c.get("auth");
    if (auth.kind === "session") {
      return c.json({ user: auth.user, token: null });
    }
    return c.json({
      user: null,
      token: { id: auth.token.id, name: auth.token.name, prefix: auth.token.prefix },
    });
  });

  return app;
}
