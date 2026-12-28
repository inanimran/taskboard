import type { Db } from "@taskboard/core";
import {
  acceptUserLink,
  bootstrapUserWithSession,
  changePasswordAndCreateSession,
  deleteSession,
  hashToken,
  hasUser,
  InvalidLinkError,
  inspectUserLink,
  type LoginThrottle,
  type LoginThrottleStatus,
  loginThrottleKey,
  loginWithSession,
  sessionIdOf,
  setUserCredentials,
  setupCodesMatch,
  verifyPasswordById,
} from "@taskboard/platform";
import { ServiceError } from "@taskboard/platform/errors";
import type { Context } from "hono";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { clearSessionCookie, parseClientId, SESSION_COOKIE, setSessionCookie } from "../auth";
import type { EventHub } from "../events";
import { type AppEnv, errorBody, parseBody, requireSession } from "../http";
import { clientIp, throttleIp } from "../ip";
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
    email: z.string(),
    password: z.string(),
  })
  .strict();

const emailChangeSchema = z
  .object({
    current: z.string().min(1),
    email: z.string(),
  })
  .strict();

const linkInspectSchema = z.object({ token: z.string().default("") }).strict();

const linkAcceptSchema = z
  .object({
    token: z.string().default(""),
    username: z.string().optional(),
    email: z.string().optional(),
    password: z.string().default(""),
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
  linkThrottle: LoginThrottle;
  linkFormThrottle: LoginThrottle;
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
  linkThrottle,
  linkFormThrottle,
  setupCode,
  secureCookies,
  trustProxy,
  events,
}: AuthRouteDeps) {
  const app = new Hono<AppEnv>();
  let activeSetupCode = setupCode ?? null;

  function requestOrigin(c: Context<AppEnv>): { origin?: string } {
    const origin = parseClientId(c.req.header("x-taskboard-client"));
    return origin ? { origin } : {};
  }

  async function endExistingSession(c: Context<AppEnv>, fallbackUserId: string): Promise<void> {
    const oldToken = getCookie(c, SESSION_COOKIE);
    if (!oldToken) return;
    const oldUserId = await deleteSession(db, oldToken);
    events.invalidate({
      kind: "session",
      sessionId: sessionIdOf(oldToken),
      userId: oldUserId ?? fallbackUserId,
    });
  }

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
    const ipKey = throttleIp(ip);
    const accountKey = `user:${auth.user.id}:session:${sessionIdOf(auth.sessionToken)}`;
    const ipNow = throttle.check(ipKey, at);
    if (!ipNow.allowed) return { ok: false, response: throttleReply(c, ipNow) };
    const accountNow = accountThrottle.check(accountKey, at);
    if (!accountNow.allowed) return { ok: false, response: throttleReply(c, accountNow) };

    throttle.reserve(ipKey, at);
    accountThrottle.reserve(accountKey, at);

    let verified: Awaited<ReturnType<typeof verifyPasswordById>>;
    try {
      verified = await verifyPasswordById(db, auth.user.id, current);
    } catch (err) {
      throttle.release(ipKey, at);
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
    throttle.succeed(ipKey);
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
    const ipKey = throttleIp(ip);
    const at = now();
    const ipStatus = setupThrottle.check(ipKey, at);
    if (!ipStatus.allowed) return throttleReply(c, ipStatus);
    const codeStatus = setupCodeThrottle.check("setup-code", at);
    if (!codeStatus.allowed) return throttleReply(c, codeStatus);

    const { code, username, email, password } = await parseBody(c, setupSchema);
    const ipNow = setupThrottle.check(ipKey, at);
    if (!ipNow.allowed) return throttleReply(c, ipNow);
    const codeNow = setupCodeThrottle.check("setup-code", at);
    if (!codeNow.allowed) return throttleReply(c, codeNow);

    setupThrottle.reserve(ipKey, at);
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
    setupThrottle.succeed(ipKey);
    setupCodeThrottle.succeed("setup-code");

    const created = await bootstrapUserWithSession(db, { username, email, password }, at);
    if (!created) return setupDone(c);
    activeSetupCode = null;

    await endExistingSession(c, created.user.id);
    setSessionCookie(c, created.sessionToken, { secureCookies, trustProxy });
    setActor(created.user.username);
    events.publish({
      entity: "user",
      id: created.user.id,
      boardId: null,
      action: "created",
      ...requestOrigin(c),
    });
    log.info({ component: "auth", ip }, "signed in");
    return c.json({ user: created.user });
  });

  app.post("/auth/login", async (c) => {
    if (c.req.header("x-taskboard") !== "1") {
      return c.json(
        errorBody({ status: 403, code: "csrf_failed", message: "Missing X-Taskboard header" }),
        403,
      );
    }

    const ip = clientIp(c, trustProxy);
    const ipKey = throttleIp(ip);
    const at = now();
    // Check the IP before reading the body so a throttled caller cannot force parsing.
    const ipStatus = throttle.check(ipKey, at);
    if (!ipStatus.allowed) return throttleReply(c, ipStatus);

    const { username, password } = await parseBody(c, loginSchema);
    const userKey = await loginThrottleKey(db, username);
    const ipNow = throttle.check(ipKey, at);
    if (!ipNow.allowed) return throttleReply(c, ipNow);
    const userNow = usernameThrottle.check(userKey, at);
    if (!userNow.allowed) return throttleReply(c, userNow);

    // Reserve both attempts before the async password check so parallel guesses cannot exceed the
    // limits: the attempt is counted now and cleared on success.
    throttle.reserve(ipKey, at);
    usernameThrottle.reserve(userKey, at);

    let signedIn: Awaited<ReturnType<typeof loginWithSession>>;
    try {
      signedIn = await loginWithSession(db, username, password, at);
    } catch (err) {
      throttle.release(ipKey, at);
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
    throttle.succeed(ipKey);
    usernameThrottle.succeed(userKey);

    await endExistingSession(c, signedIn.user.id);
    setSessionCookie(c, signedIn.sessionToken, { secureCookies, trustProxy });
    setActor(signedIn.user.username);
    log.info({ component: "auth", ip }, "signed in");
    return c.json({ user: signedIn.user });
  });

  app.post("/auth/password", async (c) => {
    const auth = requireSession(c);
    const ip = clientIp(c, trustProxy);
    const ipKey = throttleIp(ip);
    const at = now();
    const ipStatus = throttle.check(ipKey, at);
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
    events.publish({
      entity: "user",
      id: changed.user.id,
      boardId: null,
      action: "updated",
      ...(c.get("ctx").origin ? { origin: c.get("ctx").origin } : {}),
    });
    log.info({ component: "auth", userId: changed.user.id }, "password reset");
    return c.json({ user: changed.user });
  });

  app.post("/auth/username", async (c) => {
    const auth = requireSession(c);
    const ip = clientIp(c, trustProxy);
    const ipKey = throttleIp(ip);
    const at = now();
    const ipStatus = throttle.check(ipKey, at);
    if (!ipStatus.allowed) return throttleReply(c, ipStatus);

    const { current, username } = await parseBody(c, usernameSchema);
    const check = await verifyCurrentPassword(c, auth, current, at);
    if (!check.ok) return check.response;

    const user = await setUserCredentials(
      db,
      auth.user.id,
      { username },
      {
        requireEnabled: true,
        expectedPasswordHash: check.passwordHash,
      },
    );
    events.publish({
      entity: "user",
      id: user.id,
      boardId: null,
      action: "updated",
      ...(c.get("ctx").origin ? { origin: c.get("ctx").origin } : {}),
    });
    return c.json({ user });
  });

  app.post("/auth/email", async (c) => {
    const auth = requireSession(c);
    const ip = clientIp(c, trustProxy);
    const ipKey = throttleIp(ip);
    const at = now();
    const ipStatus = throttle.check(ipKey, at);
    if (!ipStatus.allowed) return throttleReply(c, ipStatus);

    const { current, email } = await parseBody(c, emailChangeSchema);
    const check = await verifyCurrentPassword(c, auth, current, at);
    if (!check.ok) return check.response;

    const user = await setUserCredentials(
      db,
      auth.user.id,
      { email },
      {
        requireEnabled: true,
        expectedPasswordHash: check.passwordHash,
      },
    );
    events.publish({
      entity: "user",
      id: user.id,
      boardId: null,
      action: "updated",
      ...(c.get("ctx").origin ? { origin: c.get("ctx").origin } : {}),
    });
    return c.json({ user });
  });

  app.post("/auth/link", async (c) => {
    if (c.req.header("x-taskboard") !== "1") {
      return c.json(
        errorBody({ status: 403, code: "csrf_failed", message: "Missing X-Taskboard header" }),
        403,
      );
    }
    const ip = clientIp(c, trustProxy);
    const ipKey = throttleIp(ip);
    const at = now();
    const ipStatus = linkThrottle.check(ipKey, at);
    if (!ipStatus.allowed) return throttleReply(c, ipStatus);

    const { token } = await parseBody(c, linkInspectSchema);
    const ipNow = linkThrottle.check(ipKey, at);
    if (!ipNow.allowed) return throttleReply(c, ipNow);
    const reserved = linkThrottle.reserve(ipKey, at);
    if (!reserved.allowed) return throttleReply(c, reserved);
    let inspected: Awaited<ReturnType<typeof inspectUserLink>>;
    try {
      inspected = await inspectUserLink(db, token, at);
    } catch (err) {
      if (err instanceof InvalidLinkError) {
        log.warn({ component: "auth", ip, reason: "link" }, "link failed");
      } else {
        linkThrottle.release(ipKey, at);
      }
      throw err;
    }
    linkThrottle.succeed(ipKey);
    return c.json(inspected);
  });

  app.post("/auth/link/accept", async (c) => {
    if (c.req.header("x-taskboard") !== "1") {
      return c.json(
        errorBody({ status: 403, code: "csrf_failed", message: "Missing X-Taskboard header" }),
        403,
      );
    }
    const ip = clientIp(c, trustProxy);
    const ipKey = throttleIp(ip);
    const at = now();
    const ipStatus = linkThrottle.check(ipKey, at);
    if (!ipStatus.allowed) return throttleReply(c, ipStatus);

    const { token, username, email, password } = await parseBody(c, linkAcceptSchema);
    const ipNow = linkThrottle.check(ipKey, at);
    if (!ipNow.allowed) return throttleReply(c, ipNow);
    const reserved = linkThrottle.reserve(ipKey, at);
    if (!reserved.allowed) return throttleReply(c, reserved);

    // Check the token before form throttling and hashing; only bad tokens keep the IP failure.
    try {
      await inspectUserLink(db, token, at);
    } catch (err) {
      if (err instanceof InvalidLinkError) {
        log.warn({ component: "auth", ip, reason: "link" }, "link failed");
      } else {
        linkThrottle.release(ipKey, at);
      }
      throw err;
    }
    linkThrottle.release(ipKey, at);

    const formKey = `link-form:${hashToken(token)}`;
    const formStatus = linkFormThrottle.check(formKey, at);
    if (!formStatus.allowed) return throttleReply(c, formStatus);
    const formReserved = linkFormThrottle.reserve(formKey, at);
    if (!formReserved.allowed) return throttleReply(c, formReserved);

    let accepted: Awaited<ReturnType<typeof acceptUserLink>>;
    try {
      accepted = await acceptUserLink(
        db,
        token,
        {
          ...(username !== undefined ? { username } : {}),
          ...(email !== undefined ? { email } : {}),
          password,
        },
        at,
      );
    } catch (err) {
      if (err instanceof InvalidLinkError) {
        linkFormThrottle.release(formKey, at);
        linkThrottle.reserve(ipKey, at);
        log.warn({ component: "auth", ip, reason: "link" }, "link failed");
      } else if (err instanceof ServiceError) {
        // A form mistake on a valid link stays off the IP bucket but counts per link.
        log.warn({ component: "auth", ip, reason: "link_form" }, "link failed");
      } else {
        linkFormThrottle.release(formKey, at);
      }
      throw err;
    }
    linkFormThrottle.succeed(formKey);
    linkThrottle.succeed(ipKey);

    await endExistingSession(c, accepted.user.id);
    setSessionCookie(c, accepted.sessionToken, { secureCookies, trustProxy });
    setActor(accepted.user.username);
    if (accepted.kind === "reset") events.invalidateSessions(accepted.user.id);
    events.publish({
      entity: "user",
      id: accepted.user.id,
      boardId: null,
      action: accepted.kind === "invite" ? "created" : "updated",
      ...requestOrigin(c),
    });
    log.info({ component: "auth", ip, userId: accepted.user.id }, "link used");
    if (accepted.kind === "reset") {
      log.info({ component: "auth", ip, userId: accepted.user.id }, "password reset");
    }
    return c.json({ user: accepted.user });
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
