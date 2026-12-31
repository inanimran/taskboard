import { randomBytes } from "node:crypto";
import { type Db, FileStore, Storages } from "@taskboard/core";
import "./accountState";
import { LoginThrottle } from "@taskboard/platform";
import { Hono, type MiddlewareHandler } from "hono";
import { compress } from "hono/compress";
import { cors } from "hono/cors";
import { etag, RETAINED_304_HEADERS } from "hono/etag";
import { createAuthMiddleware, isFileAddress } from "./auth";
import { answerEarly, endsConnection } from "./body";
import type { EventHub } from "./events";
import { type AppEnv, errorBody, mapError } from "./http";
import { log, loggedPath, runWithRequest, withRequestId } from "./log";
import { handleMcpRequest } from "./mcp";
import { createPublisher } from "./publish";
import { activityRoutes } from "./routes/activity";
import { agentChangeRoutes } from "./routes/agentChanges";
import { authRoutes } from "./routes/auth";
import { boardRoutes } from "./routes/boards";
import { commentRoutes } from "./routes/comments";
import { eventRoutes } from "./routes/events";
import { attachmentRoutes, fileRoutes } from "./routes/files";
import { labelRoutes } from "./routes/labels";
import { memberRoutes } from "./routes/members";
import { propertyRoutes } from "./routes/properties";
import { serverRoutes } from "./routes/server";
import { ownSettingsRoutes, workspaceSettingsRoutes } from "./routes/settings";
import { stageRoutes } from "./routes/stages";
import { taskRoutes } from "./routes/tasks";
import { tokenRoutes } from "./routes/tokens";
import { trashRoutes } from "./routes/trash";
import { ownWorkspaceRoutes, workspaceRoutes } from "./routes/workspaces";
import { webUiMiddlewares } from "./static";

const isEventStream = (path: string): boolean => /^\/api\/v1\/workspaces\/[^/]+\/events$/.test(path);
export type CreateAppDeps = {
  db: Db;
  now?: () => Date;
  throttle?: LoginThrottle;
  /** Wrong passwords for one typed name, per address and from all addresses together. */
  addressNameThrottle?: LoginThrottle;
  nameThrottle?: LoginThrottle;
  accountThrottle?: LoginThrottle;
  events: EventHub;
  /** Where uploaded files go; without it files are off. */
  files?: FileStore;
  /** Cookie Secure flag; set when served over HTTPS. */
  secureCookies?: boolean;
  /** Number of reverse-proxy hops to trust for client IP, cookies and request origin (0 = none). */
  trustProxy?: number;
  /** Allowed origin for a separately deployed web UI (credentials enabled). */
  corsOrigin?: string;
  /** Directory with the built web UI to serve from the same origin (optional). */
  webDist?: string;
  /** Name shown in the web UI (default "taskboard"). */
  appName?: string;
  /** One-time code that lets the first visitor create the account; none when it exists. */
  setupCode?: string;
  setupThrottle?: LoginThrottle;
  setupCodeThrottle?: LoginThrottle;
  linkThrottle?: LoginThrottle;
  /** Refused usernames and emails: per link and per account, so nobody's tries count against others. */
  takenByLinkThrottle?: LoginThrottle;
  takenByAccountThrottle?: LoginThrottle;
  /** Per-link form mistakes on a valid link (taken names, short passwords); much higher than IP. */
  linkFormThrottle?: LoginThrottle;
};

export async function createApp(deps: CreateAppDeps) {
  const { db, events } = deps;
  const now = deps.now ?? (() => new Date());
  // Generous because many people can share one address; the limits by name do the real work. An account
  // has two names, its username and email, each with limits of its own that say nothing about the other.
  const throttle = deps.throttle ?? new LoginThrottle({ maxAttempts: 100, windowMs: 15 * 60_000 });
  const addressNameThrottle = deps.addressNameThrottle ?? new LoginThrottle();
  const nameThrottle = deps.nameThrottle ?? new LoginThrottle({ maxAttempts: 20, windowMs: 15 * 60_000 });
  const accountThrottle = deps.accountThrottle ?? new LoginThrottle();
  const setupThrottle = deps.setupThrottle ?? new LoginThrottle();
  // All addresses together: generous, so a stranger's wrong guesses can't keep the owner out.
  const setupCodeThrottle =
    deps.setupCodeThrottle ?? new LoginThrottle({ maxAttempts: 100, windowMs: 15 * 60_000 });
  // Generous because many people can share one address; link tokens are long random values.
  const linkThrottle = deps.linkThrottle ?? new LoginThrottle({ maxAttempts: 100, windowMs: 15 * 60_000 });
  const linkFormThrottle =
    deps.linkFormThrottle ?? new LoginThrottle({ maxAttempts: 50, windowMs: 60 * 60_000 });
  // Whether a name or email exists cannot be hidden from somebody who tries to take it, only made slow.
  const perHour = (maxAttempts: number) => new LoginThrottle({ maxAttempts, windowMs: 60 * 60_000 });
  const takenByLinkThrottle = deps.takenByLinkThrottle ?? perHour(10);
  const takenByAccountThrottle = deps.takenByAccountThrottle ?? perHour(10);
  const secureCookies = deps.secureCookies ?? false;
  const trustProxy = deps.trustProxy ?? 0;

  const files =
    deps.files ??
    new FileStore({
      storages: new Storages({ storage: null, local: null, s3: null }),
      maxFileBytes: null,
      workspaceBytes: null,
    });

  const publish = createPublisher({ db, events });

  const app = new Hono<AppEnv>();

  app.use("*", async (c, next) => {
    await next();
    c.res.headers.set("X-Content-Type-Options", "nosniff");
  });

  app.use("*", async (c, next) => {
    const requestId = randomBytes(16).toString("hex");
    await runWithRequest(requestId, async () => {
      const start = performance.now();
      await next();
      const status = c.res?.status ?? 500;
      c.res.headers.set("X-Request-Id", requestId);
      if (c.req.path === "/healthz") return;
      const ms = Math.round(performance.now() - start);
      const fields = { method: c.req.method, path: loggedPath(c.req.path), status, ms };
      if (status >= 500) log.error(fields, "request");
      else if (
        c.req.path === "/api" ||
        c.req.path.startsWith("/api/") ||
        c.req.path === "/mcp" ||
        c.req.path.startsWith("/mcp/")
      ) {
        log.info(fields, "request");
      } else {
        log.debug(fields, "request");
      }
    });
  });

  // No cache keeps an answer, the browser's own included: signing out could not empty that one, and the
  // next person there could read it. Whoever keeps an ETag themselves still gets a 304.
  app.use("/api/v1/*", async (c, next) => {
    await next();
    // A file says itself that it must be asked for each time; it is too large to send again for that.
    if (isFileAddress(c.req.path) && (c.res.ok || c.res.status === 304)) return;
    c.res.headers.set("Cache-Control", "no-store");
  });

  if (deps.corsOrigin) {
    app.use(
      "*",
      cors({
        origin: deps.corsOrigin,
        credentials: true,
        allowHeaders: [
          "Content-Type",
          "Authorization",
          "X-Taskboard",
          "X-Taskboard-Client",
          "Idempotency-Key",
          "X-Filename",
        ],
        allowMethods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
        exposeHeaders: ["X-Request-Id"],
      }),
    );
  }

  app.use("/api/v1/*", createAuthMiddleware({ db, now, events, secureCookies, trustProxy }));

  // Compress JSON API and static responses. The SSE stream, files and MCP endpoint must stream untouched.
  const compressResponses: MiddlewareHandler = compress();
  app.use("*", (c, next) => {
    const path = c.req.path;
    if (isEventStream(path) || isFileAddress(path) || path === "/mcp" || path.startsWith("/mcp/"))
      return next();
    return compressResponses(c, next);
  });

  // ETag / 304 for GET /api/v1/*, except the SSE stream and files. Keep Set-Cookie on 304 responses.
  const etagResponses: MiddlewareHandler = etag({
    retainedHeaders: [...RETAINED_304_HEADERS, "set-cookie"],
  });
  app.use("/api/v1/*", (c, next) => {
    if (isEventStream(c.req.path) || isFileAddress(c.req.path)) return next();
    return etagResponses(c, next);
  });

  app.get("/healthz", (c) => c.json({ ok: true }));

  app.all("/mcp", (c) => handleMcpRequest(c.req.raw, { db, now, events, trustProxy, files }));

  app.route(
    "/api/v1",
    authRoutes({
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
      setupCode: deps.setupCode,
      secureCookies,
      trustProxy,
      events,
      publish,
      files,
    }),
  );
  const account = { db, now, events, publish };
  app.route("/api/v1", ownSettingsRoutes(account));
  app.route("/api/v1", ownWorkspaceRoutes(account));
  app.route("/api/v1", serverRoutes(account));
  app.route("/api/v1", fileRoutes({ files, corsOrigin: deps.corsOrigin }));

  // Everything in a workspace; the sign-in check has found it and made the context for it.
  for (const routes of [
    workspaceRoutes(account),
    memberRoutes(account),
    workspaceSettingsRoutes(account),
    tokenRoutes({ events }),
    eventRoutes({ hub: events, db, now }),
    boardRoutes,
    stageRoutes,
    labelRoutes,
    propertyRoutes,
    taskRoutes,
    attachmentRoutes({ files }),
    commentRoutes,
    activityRoutes,
    agentChangeRoutes,
    trashRoutes,
  ]) {
    app.route("/api/v1/workspaces/:workspace", routes);
  }

  if (deps.webDist) {
    for (const middleware of webUiMiddlewares(deps.webDist, deps.appName)) app.use("*", middleware);
  }

  app.notFound((c) => {
    return c.json(errorBody({ status: 404, code: "not_found", message: "Not found" }), 404);
  });

  app.onError(async (err, c) => {
    const mapping = mapError(err);
    let res: Response;
    if (mapping.status >= 500) {
      log.error({ component: "server", err }, "request failed");
      res = c.json(errorBody({ ...mapping, message: withRequestId(mapping.message) }), mapping.status);
    } else {
      res = c.json(errorBody(mapping), mapping.status);
    }
    // The rest of a file may still be on its way.
    if (c.get("signInAgain")) return await answerEarly(res, c.req.raw);
    if (endsConnection(mapping.status)) res.headers.set("Connection", "close");
    return res;
  });

  return app;
}
