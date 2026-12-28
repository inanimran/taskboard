import type { Db } from "@taskboard/core";
import {
  bootstrapUser,
  changePasswordAndCreateSession,
  createSession,
  deleteSession,
  hasUser,
  type LoginThrottle,
  type LoginThrottleStatus,
  loginWithSession,
  sessionIdOf,
  setUserCredentials,
  setupCodesMatch,
  verifyLoginWithHash,
} from "@taskboard/platform";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { clearSessionCookie, setSessionCookie } from "../auth";
import type { EventHub } from "../events";
import { type AppEnv, errorBody, parseBody, requireSession } from "../http";
import { clientIp } from "../ip";
import { log, setActor } from "../log";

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

const usernameSchema = z
  .object({
    current: z.string().min(1),
    username: z.string().min(1),
  })
  .strict();

const setupSchema = z
  .object({
    code: z.string().min(1),
    username: z.string(),
    password: z.string(),
  })
  .strict();

type AuthRouteDeps = {
  db: Db;
  now: () => Date;
  throttle: LoginThrottle;
  usernameThrottle: LoginThrottle;
  accountThrottle: LoginThrottle;
  setupThrottle: LoginThrottle;
  setupCodeThrottle: LoginThrottle;
  setupCode?: string;
  secureCookies: boolean;
  trustProxy: number;
  events: EventHub;
};

export function authRoutes({
  db,
  now,
  throttle,
  usernameThrottle,
  accountThrottle,
  setupThrottle,
  setupCodeThrottle,
  setupCode,
  secureCookies,
  trustProxy,
  events,
}: AuthRouteDeps) {
  const app = new Hono<AppEnv>();
  let activeSetupCode = setupCode ?? null;

  function setupDone(c: Context<AppEnv>): Response {
    // The code dies with the account, however the account was made.
    activeSetupCode = null;
    return c.json(errorBody({ status: 409, code: "setup_done", message: "The account already exists" }), 409);
  }

  function throttleReply(c: Context<AppEnv>, status: LoginThrottleStatus): Response {
    const retryAfterSeconds = Math.max(1, Math.ceil(status.retryAfterMs / 1000));
    log.warn({ component: "auth", ip: clientIp(c, trustProxy), reason: "throttled" }, "sign-in failed");
    c.header("Retry-After", String(retryAfterSeconds));
    return c.json(
      errorBody({
        status: 429,
        code: "throttled",
        message: `Too many failed attempts. Try again in ${retryAfterSeconds} seconds.`,
        details: { retryAfterSeconds },
      }),
      429,
    );
  }

  type CurrentPasswordResult = { ok: true; passwordHash: string } | { ok: false; response: Response };

  /** Verifies a signed-in user's current password with a bucket scoped to that session. */
  async function verifyCurrentPassword(
    c: Context<AppEnv>,
    auth: Extract<ReturnType<typeof requireSession>, { kind: "session" }>,
    current: string,
    at: Date,
  ): Promise<CurrentPasswordResult> {
    const ip = clientIp(c, trustProxy);
    const accountKey = `user:${auth.user.id}:session:${sessionIdOf(auth.sessionToken)}`;
    const ipNow = throttle.check(ip, at);
    if (!ipNow.allowed) return { ok: false, response: throttleReply(c, ipNow) };
    const accountNow = accountThrottle.check(accountKey, at);
    if (!accountNow.allowed) return { ok: false, response: throttleReply(c, accountNow) };

    throttle.reserve(ip, at);
    accountThrottle.reserve(accountKey, at);

    let verified: Awaited<ReturnType<typeof verifyLoginWithHash>>;
    try {
      verified = await verifyLoginWithHash(db, auth.user.username, current);
    } catch (err) {
      throttle.release(ip, at);
      accountThrottle.release(accountKey, at);
      throw err;
    }
    if (!verified) {
      log.warn({ component: "auth", ip, reason: "current_password" }, "sign-in failed");
      return {
        ok: false,
        response: c.json(
          errorBody({
            status: 401,
            code: "invalid_credentials",
            message: "Current password is incorrect",
          }),
          401,
        ),
      };
    }
    throttle.succeed(ip);
    accountThrottle.succeed(accountKey);
    return { ok: true, passwordHash: verified.passwordHash };
  }

  app.get("/auth/setup", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ needed: !(await hasUser(db)) });
  });

  app.post("/auth/setup", async (c) => {
    if (c.req.header("x-taskboard") !== "1") {
      return c.json(
        errorBody({ status: 403, code: "csrf_failed", message: "Missing X-Taskboard header" }),
        403,
      );
    }
    if (await hasUser(db)) return setupDone(c);

    const ip = clientIp(c, trustProxy);
    const at = now();
    const ipStatus = setupThrottle.check(ip, at);
    if (!ipStatus.allowed) return throttleReply(c, ipStatus);
    const codeStatus = setupCodeThrottle.check("setup-code", at);
    if (!codeStatus.allowed) return throttleReply(c, codeStatus);

    const { code, username, password } = await parseBody(c, setupSchema);
    const ipNow = setupThrottle.check(ip, at);
    if (!ipNow.allowed) return throttleReply(c, ipNow);
    const codeNow = setupCodeThrottle.check("setup-code", at);
    if (!codeNow.allowed) return throttleReply(c, codeNow);

    setupThrottle.reserve(ip, at);
    setupCodeThrottle.reserve("setup-code", at);
    if (!activeSetupCode || !setupCodesMatch(activeSetupCode, code)) {
      log.warn({ component: "auth", ip, reason: "setup_code" }, "sign-in failed");
      return c.json(
        errorBody({
          status: 401,
          code: "invalid_setup_code",
          message: "That setup code is wrong",
        }),
        401,
      );
    }
    setupThrottle.succeed(ip);
    setupCodeThrottle.succeed("setup-code");

    const user = await bootstrapUser(db, { username, password });
    if (!user) return setupDone(c);
    activeSetupCode = null;

    const sessionToken = await createSession(db, user.id, { now: at });
    setSessionCookie(c, sessionToken, { secureCookies, trustProxy });
    setActor(user.username);
    log.info({ component: "auth", ip }, "signed in");
    return c.json({ user });
  });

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

    let signedIn: Awaited<ReturnType<typeof loginWithSession>>;
    try {
      signedIn = await loginWithSession(db, username, password, at);
    } catch (err) {
      throttle.release(ip, at);
      usernameThrottle.release(userKey, at);
      throw err;
    }
    if (!signedIn) {
      log.warn({ component: "auth", ip, reason: "credentials" }, "sign-in failed");
      return c.json(
        errorBody({ status: 401, code: "invalid_credentials", message: "Invalid username or password" }),
        401,
      );
    }
    throttle.succeed(ip);
    usernameThrottle.succeed(userKey);

    setSessionCookie(c, signedIn.sessionToken, { secureCookies, trustProxy });
    setActor(signedIn.user.username);
    log.info({ component: "auth", ip }, "signed in");
    return c.json({ user: signedIn.user });
  });

  app.post("/auth/password", async (c) => {
    const auth = requireSession(c);
    const ip = clientIp(c, trustProxy);
    const at = now();
    const ipStatus = throttle.check(ip, at);
    if (!ipStatus.allowed) return throttleReply(c, ipStatus);

    const { current, next } = await parseBody(c, passwordSchema);
    const check = await verifyCurrentPassword(c, auth, current, at);
    if (!check.ok) return check.response;

    const changed = await changePasswordAndCreateSession(db, {
      userId: auth.user.id,
      currentPasswordHash: check.passwordHash,
      nextPassword: next,
      now: at,
    });
    if (!changed) {
      return c.json(
        errorBody({
          status: 401,
          code: "invalid_credentials",
          message: "Current password is incorrect",
        }),
        401,
      );
    }
    setSessionCookie(c, changed.sessionToken, { secureCookies, trustProxy });
    // Every old session of this account is gone; close their open streams too. Other accounts and
    // API tokens stay valid.
    events.invalidateSessions(auth.user.id);
    return c.json({ user: changed.user });
  });

  app.post("/auth/username", async (c) => {
    const auth = requireSession(c);
    const ip = clientIp(c, trustProxy);
    const at = now();
    const ipStatus = throttle.check(ip, at);
    if (!ipStatus.allowed) return throttleReply(c, ipStatus);

    const { current, username } = await parseBody(c, usernameSchema);
    const check = await verifyCurrentPassword(c, auth, current, at);
    if (!check.ok) return check.response;

    const user = await setUserCredentials(db, auth.user.id, { username });
    return c.json({ user });
  });

  app.post("/auth/logout", async (c) => {
    const auth = c.get("auth");
    if (auth.kind === "session") {
      await deleteSession(db, auth.sessionToken);
      events.invalidate({
        kind: "session",
        sessionId: sessionIdOf(auth.sessionToken),
        userId: auth.user.id,
      });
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
