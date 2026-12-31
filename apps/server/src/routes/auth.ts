import { type Db, type FileStore, timezoneSchema } from "@taskboard/core";
import {
  acceptLink,
  bootstrapUserWithSession,
  changePasswordAndCreateSession,
  deleteSession,
  hashToken,
  hasUser,
  InvalidLinkError,
  inspectLink,
  joinWithInvite,
  type LoginThrottle,
  type LoginThrottleStatus,
  listWorkspacesOf,
  loginThrottleKey,
  loginWithSession,
  NameNotFreeError,
  resolveLink,
  sessionIdOf,
  setUserCredentials,
  setupCodesMatch,
  type User,
  validateSession,
  verifyPasswordById,
} from "@taskboard/platform";
import { ServiceError } from "@taskboard/platform/errors";
import type { Context } from "hono";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { clearBrowserCache, clearSessionCookie, SESSION_COOKIE, setSessionCookie } from "../auth";
import type { EventHub } from "../events";
import { ApiError, type AppEnv, errorBody, parseBody, requireSession } from "../http";
import { clientIp, throttleIp } from "../ip";
import { log, setActor } from "../log";
import type { Publisher } from "../publish";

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
    timezone: timezoneSchema.optional(),
    /** Name of the first workspace. */
    workspaceName: z.string().optional(),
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
    /** True to join as the account that is signed in, instead of making a new one. */
    join: z.literal(true).optional(),
    username: z.string().optional(),
    email: z.string().optional(),
    password: z.string().default(""),
    timezone: timezoneSchema.optional(),
  })
  .strict();

type AuthRouteDeps = {
  db: Db;
  now: () => Date;
  throttle: LoginThrottle;
  addressNameThrottle: LoginThrottle;
  nameThrottle: LoginThrottle;
  accountThrottle: LoginThrottle;
  setupThrottle: LoginThrottle;
  setupCodeThrottle: LoginThrottle;
  linkThrottle: LoginThrottle;
  linkFormThrottle: LoginThrottle;
  takenByLinkThrottle: LoginThrottle;
  takenByAccountThrottle: LoginThrottle;
  setupCode?: string;
  secureCookies: boolean;
  trustProxy: number;
  events: EventHub;
  publish: Publisher;
  files: FileStore;
};

export function authRoutes({
  db,
  now,
  throttle,
  addressNameThrottle,
  nameThrottle,
  accountThrottle,
  setupThrottle,
  setupCodeThrottle,
  linkThrottle,
  linkFormThrottle,
  takenByLinkThrottle,
  takenByAccountThrottle,
  setupCode,
  secureCookies,
  trustProxy,
  events,
  publish,
  files,
}: AuthRouteDeps) {
  const app = new Hono<AppEnv>();
  let activeSetupCode = setupCode ?? null;
  let warnedProxyHeader = false;

  async function endExistingSession(c: Context<AppEnv>, fallbackUserId: string): Promise<void> {
    const oldToken = getCookie(c, SESSION_COOKIE);
    if (!oldToken) return;
    clearBrowserCache(c);
    const oldUserId = await deleteSession(db, oldToken);
    events.invalidate({
      kind: "session",
      sessionId: sessionIdOf(oldToken),
      userId: oldUserId ?? fallbackUserId,
    });
  }

  /** Whether files can be uploaded here, and how large one may be; null for no limit. */
  const uploads = { enabled: files.enabled, maxBytes: files.maxFileBytes, canOpen: files.canOpen };

  /**
   * Who is signed in: the account, and the workspaces they are in with their role there, archived
   * ones too. Every sign-in answers the same, so nobody has to ask again after it.
   */
  async function signedIn({ id, username, email, role: serverRole, createdAt }: User) {
    return {
      user: { id, username, email, serverRole, createdAt },
      token: null,
      workspaces: await listWorkspacesOf(db, id),
      files: uploads,
    };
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

  /**
   * Runs something that may be refused because a username or email is in use, and counts only that.
   * All tries are counted first and given back after, so many at once cannot pass the limit together.
   */
  async function countingTakenNames<T>(
    c: Context<AppEnv>,
    { throttle, key }: { throttle: LoginThrottle; key: string },
    at: Date,
    run: () => Promise<T>,
  ): Promise<{ value: T } | { response: Response }> {
    const status = throttle.reserve(key, at);
    if (!status.allowed) return { response: throttleReply(c, status) };
    try {
      const value = await run();
      throttle.release(key, at);
      return { value };
    } catch (err) {
      if (!(err instanceof NameNotFreeError)) throttle.release(key, at);
      throw err;
    }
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
    const ipNow = throttle.reserve(ipKey, at);
    if (!ipNow.allowed) return { ok: false, response: throttleReply(c, ipNow) };
    const accountNow = accountThrottle.reserve(accountKey, at);
    if (!accountNow.allowed) {
      throttle.release(ipKey, at);
      return { ok: false, response: throttleReply(c, accountNow) };
    }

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
    throttle.release(ipKey, at);
    accountThrottle.succeed(accountKey);
    return { ok: true, passwordHash: verified.passwordHash };
  }

  app.get("/auth/setup", async (c) => {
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

    const { code, username, email, password, timezone, workspaceName } = await parseBody(c, setupSchema);
    const ipNow = setupThrottle.reserve(ipKey, at);
    if (!ipNow.allowed) return throttleReply(c, ipNow);
    const codeNow = setupCodeThrottle.reserve("setup-code", at);
    if (!codeNow.allowed) {
      setupThrottle.release(ipKey, at);
      return throttleReply(c, codeNow);
    }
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

    const created = await bootstrapUserWithSession(
      db,
      {
        username,
        email,
        password,
        ...(timezone ? { timezone } : {}),
        ...(workspaceName === undefined ? {} : { workspaceName }),
      },
      at,
    );
    if (!created) return setupDone(c);
    activeSetupCode = null;

    await endExistingSession(c, created.user.id);
    setSessionCookie(c, created.sessionToken, { secureCookies, trustProxy });
    setActor(created.user.username);
    await publish.user(c, created.user.id, "created");
    log.info({ component: "auth", ip }, "signed in");
    return c.json(await signedIn(created.user));
  });

  app.post("/auth/login", async (c) => {
    if (c.req.header("x-taskboard") !== "1") {
      return c.json(
        errorBody({ status: 403, code: "csrf_failed", message: "Missing X-Taskboard header" }),
        403,
      );
    }
    if (trustProxy === 0 && !warnedProxyHeader && c.req.header("x-forwarded-for") !== undefined) {
      warnedProxyHeader = true;
      log.warn(
        { component: "auth" },
        "requests come through a proxy but TRUST_PROXY is 0, so everyone shares one address for sign-in limits",
      );
    }

    const ip = clientIp(c, trustProxy);
    const ipKey = throttleIp(ip);
    const at = now();
    // Checked before the body is parsed and the name counted; the body itself has already arrived.
    const ipStatus = throttle.check(ipKey, at);
    if (!ipStatus.allowed) return throttleReply(c, ipStatus);

    const { username, password } = await parseBody(c, loginSchema);
    const nameKey = loginThrottleKey(username);
    const addressNameKey = `${ipKey}|${nameKey}`;
    // Reserve all attempts before the async password check so parallel guesses cannot exceed the
    // limits: the attempt is counted now and released on success.
    const ipNow = throttle.reserve(ipKey, at);
    if (!ipNow.allowed) return throttleReply(c, ipNow);
    const addressNameNow = addressNameThrottle.reserve(addressNameKey, at);
    if (!addressNameNow.allowed) {
      throttle.release(ipKey, at);
      return throttleReply(c, addressNameNow);
    }
    const nameNow = nameThrottle.reserve(nameKey, at);
    if (!nameNow.allowed) {
      throttle.release(ipKey, at);
      addressNameThrottle.release(addressNameKey, at);
      return throttleReply(c, nameNow);
    }

    let login: Awaited<ReturnType<typeof loginWithSession>>;
    try {
      login = await loginWithSession(db, username, password, at);
    } catch (err) {
      throttle.release(ipKey, at);
      addressNameThrottle.release(addressNameKey, at);
      nameThrottle.release(nameKey, at);
      throw err;
    }
    if (!login) {
      log.warn({ component: "auth", ip, reason: "credentials" }, "sign-in failed");
      return c.json(
        errorBody({ status: 401, code: "invalid_credentials", message: "Wrong username, email or password" }),
        401,
      );
    }
    addressNameThrottle.succeed(addressNameKey);
    nameThrottle.succeed(nameKey);
    throttle.release(ipKey, at);

    await endExistingSession(c, login.user.id);
    setSessionCookie(c, login.sessionToken, { secureCookies, trustProxy });
    setActor(login.user.username);
    log.info({ component: "auth", ip }, "signed in");
    return c.json(await signedIn(login.user));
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
    clearBrowserCache(c);
    // Every old session of this account is gone; close their open streams too. Other accounts and
    // API tokens stay valid.
    events.invalidateSessions(auth.user.id);
    await publish.user(c, changed.user.id, "updated");
    log.info({ component: "auth", userId: changed.user.id }, "password reset");
    return c.json(await signedIn(changed.user));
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

    const limit = { throttle: takenByAccountThrottle, key: auth.user.id };
    const changed = await countingTakenNames(c, limit, at, () =>
      setUserCredentials(db, auth.user.id, { username }, { expectedPasswordHash: check.passwordHash }),
    );
    if ("response" in changed) return changed.response;
    const user = changed.value;
    await publish.user(c, user.id, "updated");
    return c.json(await signedIn(user));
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

    const limit = { throttle: takenByAccountThrottle, key: auth.user.id };
    const changed = await countingTakenNames(c, limit, at, () =>
      setUserCredentials(db, auth.user.id, { email }, { expectedPasswordHash: check.passwordHash }),
    );
    if ("response" in changed) return changed.response;
    const user = changed.value;
    await publish.user(c, user.id, "updated");
    return c.json(await signedIn(user));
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
    const reserved = linkThrottle.reserve(ipKey, at);
    if (!reserved.allowed) return throttleReply(c, reserved);
    let inspected: Awaited<ReturnType<typeof inspectLink>>;
    try {
      inspected = await inspectLink(db, token, at);
    } catch (err) {
      if (err instanceof InvalidLinkError) {
        log.warn({ component: "auth", ip, reason: "link" }, "link failed");
      } else {
        linkThrottle.release(ipKey, at);
      }
      throw err;
    }
    linkThrottle.release(ipKey, at);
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

    const { token, join, username, email, password, timezone } = await parseBody(c, linkAcceptSchema);
    const reserved = linkThrottle.reserve(ipKey, at);
    if (!reserved.allowed) return throttleReply(c, reserved);

    // Resolve the token once before form throttling and hashing; only bad tokens keep the IP failure.
    let resolved: Awaited<ReturnType<typeof resolveLink>>;
    try {
      resolved = await resolveLink(db, token, at);
    } catch (err) {
      if (err instanceof InvalidLinkError) {
        log.warn({ component: "auth", ip, reason: "link" }, "link failed");
      } else {
        linkThrottle.release(ipKey, at);
      }
      throw err;
    }
    linkThrottle.release(ipKey, at);

    if (join) {
      const user = await validateSession(db, getCookie(c, SESSION_COOKIE) ?? "", at);
      if (!user) throw new ApiError(401, "unauthorized", "Authentication required");
      setActor(user.username);
      const joined = await joinWithInvite(db, resolved, user.id, at);
      publish.member(c, joined.workspaceId, user.id);
      await publish.workspace(c, joined.workspaceId, "joined", [user.id]);
      log.info({ component: "auth", ip, userId: user.id, workspaceId: joined.workspaceId }, "link used");
      return c.json(await signedIn(user));
    }

    const formKey = `link-form:${hashToken(token)}`;
    const formReserved = linkFormThrottle.reserve(formKey, at);
    if (!formReserved.allowed) return throttleReply(c, formReserved);

    let accepted: Awaited<ReturnType<typeof acceptLink>>;
    try {
      const form = {
        ...(username !== undefined ? { username } : {}),
        ...(email !== undefined ? { email } : {}),
        ...(timezone !== undefined ? { timezone } : {}),
        password,
      };
      const limit = { throttle: takenByLinkThrottle, key: formKey };
      const outcome = await countingTakenNames(c, limit, at, () => acceptLink(db, resolved, form, at));
      if ("response" in outcome) {
        linkFormThrottle.release(formKey, at);
        return outcome.response;
      }
      accepted = outcome.value;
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

    await endExistingSession(c, accepted.user.id);
    setSessionCookie(c, accepted.sessionToken, { secureCookies, trustProxy });
    setActor(accepted.user.username);
    if (accepted.kind === "reset") events.invalidateSessions(accepted.user.id);
    await publish.user(c, accepted.user.id, accepted.kind === "invite" ? "created" : "updated");
    log.info({ component: "auth", ip, userId: accepted.user.id }, "link used");
    if (accepted.kind === "reset") {
      log.info({ component: "auth", ip, userId: accepted.user.id }, "password reset");
    }
    return c.json(await signedIn(accepted.user));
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
    clearBrowserCache(c);
    return c.body(null, 204);
  });

  app.get("/auth/me", async (c) => {
    const auth = c.get("auth");
    if (auth.kind === "session") {
      return c.json(await signedIn(auth.user));
    }
    const { id, name, prefix, userId, workspaceId } = auth.token;
    return c.json({
      user: null,
      token: { id, name, prefix, userId },
      workspaces: (await listWorkspacesOf(db, userId)).filter((workspace) => workspace.id === workspaceId),
      files: uploads,
    });
  });

  return app;
}
