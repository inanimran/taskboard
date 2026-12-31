import { type Ctx, createCtx, type Db, requestScopeOf, requestScopeSql } from "@taskboard/core";
import {
  DEFAULT_SESSION_TTL_DAYS,
  type RequestScope,
  validateSessionState,
  verifyApiToken,
} from "@taskboard/platform";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { ACCOUNT_BODY, API_BODY, PUBLIC_BODY, receiveBody } from "./body";
import type { EventHub } from "./events";
import { ApiError, type AppEnv, type AuthInfo } from "./http";
import { log, setActor, setWorkspace } from "./log";

export const SESSION_COOKIE = "tb_session";
export const SESSION_MAX_AGE_SECONDS = DEFAULT_SESSION_TTL_DAYS * 24 * 60 * 60;
const BEARER_PREFIX = "Bearer ";
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Accepts the optional X-Taskboard-Client header only when it is 1-64 safe characters. */
export function parseClientId(value: string | null | undefined): string | undefined {
  return value && CLIENT_ID_RE.test(value) ? value : undefined;
}

export function bearerToken(header: string | null | undefined): string | null {
  if (!header || header.length <= BEARER_PREFIX.length) return null;
  if (header.slice(0, BEARER_PREFIX.length).toLowerCase() !== BEARER_PREFIX.toLowerCase()) return null;
  const token = header.slice(BEARER_PREFIX.length).trim();
  return token || null;
}

type CookieSecurity = { secureCookies: boolean; trustProxy: number };

type HeadersLike = { get(name: string): string | null };

/**
 * The protocol appended by the trusted proxy hop in X-Forwarded-Proto, or null when the header is
 * absent, shorter than the trusted hop count, or not http/https. Entries further left are
 * client-controlled and ignored, matching the X-Forwarded-For hop handling.
 */
function forwardedProto(headers: HeadersLike, trustProxy: number): "http" | "https" | null {
  if (trustProxy <= 0) return null;
  const raw = headers.get("x-forwarded-proto");
  if (!raw) return null;
  const hops = raw
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (hops.length < trustProxy) return null;
  const proto = hops[hops.length - trustProxy];
  return proto === "http" || proto === "https" ? proto : null;
}

/** Secure when forced, or when a trusted reverse proxy reports the browser used HTTPS. */
export function cookiesAreSecure(c: Context, opts: CookieSecurity): boolean {
  if (opts.secureCookies) return true;
  return forwardedProto(c.req.raw.headers, opts.trustProxy) === "https";
}

/**
 * Public origin for links in prompt text. Only a trusted proxy's X-Forwarded-Proto changes the
 * scheme; the host still comes from the request URL (Host header). X-Forwarded-Host is ignored, so
 * a forged Host header can change the link's host but nothing else: the link is only prompt text
 * shown to the owner, with no secrets or absolute URLs in responses.
 */
export function requestOrigin(url: string | URL, headers: HeadersLike, trustProxy: number): string {
  const parsed = new URL(url);
  const proto = forwardedProto(headers, trustProxy);
  return proto ? `${proto}://${parsed.host}` : parsed.origin;
}

export function setSessionCookie(
  c: Context,
  token: string,
  opts: CookieSecurity & { maxAgeSeconds?: number },
): void {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    secure: cookiesAreSecure(c, opts),
    maxAge: opts.maxAgeSeconds ?? SESSION_MAX_AGE_SECONDS,
  });
}

export function clearSessionCookie(c: Context, opts: CookieSecurity): void {
  deleteCookie(c, SESSION_COOKIE, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    secure: cookiesAreSecure(c, opts),
  });
}

/** Files are the only answers a browser keeps. When a session ends they go, before somebody else sits there. */
export function clearBrowserCache(c: Context): void {
  c.header("Clear-Site-Data", '"cache"');
}

export type RequestCtxDeps = {
  db: Db;
  now: () => Date;
  events: EventHub;
};

export type AuthMiddlewareDeps = RequestCtxDeps & CookieSecurity;

/** With `s`, since a line break may be part of a path; one that did not match would name no workspace. */
const WORKSPACE_PATH = /^\/api\/v1\/workspaces\/([^/]+)(\/.*)?$/s;
/** An address or an id; nothing else can name a workspace. */
const WORKSPACE_REF = /^[A-Za-z0-9_-]{1,64}$/;

/** The workspace a path names, and what comes after it. Every route inside one starts like this. */
function workspacePathOf(path: string): { ref: string | null; rest: string } | null {
  const match = WORKSPACE_PATH.exec(path);
  if (!match) return null;
  const [, ref = "", rest = ""] = match;
  return { ref: WORKSPACE_REF.test(ref) ? ref : null, rest };
}

/** A file is asked for without its workspace, since links in texts do not know its address. */
const FILE_ADDRESS = /^\/api\/v1\/files\/([^/]+)\/?$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** True for the contents of a file, which are no JSON and have headers of their own. */
export const isFileAddress = (path: string): boolean => FILE_ADDRESS.test(path);

/** An upload can be far too large to wait for as a whole, so its route takes it as it arrives. */
const isUpload = (method: string, path: string): boolean =>
  method === "POST" && /^\/tasks\/[^/]+\/files\/?$/.test(workspacePathOf(path)?.rest ?? "");

/** What still works in an archived workspace: seeing that it is, bringing it back, and leaving. */
const IN_ARCHIVED = new Set(["GET ", "POST /archive", "POST /unarchive", "POST /leave"]);

/** Builds the per-request core context shared by REST and MCP. An agent key acts without a role. */
export function createRequestCtx(
  deps: RequestCtxDeps,
  actor: string,
  userId: string | null,
  { tz, workspace, role }: RequestScope,
  origin?: string,
  baseUrl?: string,
  keyId?: string,
): Ctx {
  if (!workspace) throw new ApiError(404, "not_found", "Workspace not found");
  return createCtx({
    db: deps.db,
    actor,
    userId,
    role,
    now: deps.now,
    tz,
    workspace,
    ...(origin ? { origin } : {}),
    ...(baseUrl ? { baseUrl } : {}),
    ...(keyId ? { keyId } : {}),
    ...(keyId || userId ? { idempotencyScope: keyId ? `token:${keyId}` : `user:${userId}` } : {}),
    onChange: (event) => {
      const { audience, ...rest } = event;
      deps.events.publish(rest, { ...audience, workspaceIds: [workspace.id] });
    },
    onError: (message, err) => log.error({ component: "events", err }, message),
  });
}

const isPublicRoute = (method: string, path: string): boolean =>
  (method === "POST" &&
    (path === "/api/v1/auth/login" || path === "/api/v1/auth/link" || path === "/api/v1/auth/link/accept")) ||
  (path === "/api/v1/auth/setup" && (method === "GET" || method === "POST"));

/**
 * Finds out who asks and what they may reach. The answer holds for the moment it is given, so it is
 * asked for again once the body is here: somebody may have been removed while it was on its way. The
 * first time keeps a stranger from sending us anything large or slow.
 */
export function createAuthMiddleware({
  db,
  now,
  events,
  secureCookies,
  trustProxy,
}: AuthMiddlewareDeps): MiddlewareHandler<AppEnv> {
  const signIn = async (c: Context<AppEnv>): Promise<void> => {
    const { method, path } = c.req;
    const named = workspacePathOf(path);
    // Written in any case, like everywhere else an id of this kind is written.
    const file = FILE_ADDRESS.exec(path)?.[1]?.toLowerCase();
    const wanted = file === undefined ? (named?.ref ?? null) : { file };
    const authorization = c.req.header("authorization");
    let auth: AuthInfo;
    let actor: string;
    let userId: string | null;
    let scope: RequestScope;

    const scopeOptions = { scopeSql: requestScopeSql(wanted), parseScope: requestScopeOf };
    if (authorization?.toLowerCase().startsWith("bearer")) {
      const raw = bearerToken(authorization);
      const token = raw ? await verifyApiToken(db, raw, now(), scopeOptions) : null;
      if (!token) throw new ApiError(401, "unauthorized", "Invalid or revoked API token");
      auth = { kind: "token", token };
      actor = `token:${token.name}`;
      userId = token.userId;
      scope = { tz: token.tz, workspace: token.workspace, role: null, archived: token.archived };
    } else {
      const sessionToken = getCookie(c, SESSION_COOKIE);
      const state = sessionToken ? await validateSessionState(db, sessionToken, now(), scopeOptions) : null;
      if (!sessionToken || !state) throw new ApiError(401, "unauthorized", "Authentication required");

      const isWrite = !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
      if (isWrite && c.req.header("x-taskboard") !== "1") {
        throw new ApiError(403, "csrf_failed", "Missing X-Taskboard header");
      }
      if (state.slid) {
        const maxAgeSeconds = Math.max(1, Math.round((state.expiresAt.getTime() - now().getTime()) / 1000));
        setSessionCookie(c, sessionToken, { secureCookies, trustProxy, maxAgeSeconds });
      }
      auth = { kind: "session", user: state.user, sessionToken };
      actor = state.user.username;
      userId = state.user.id;
      scope = { tz: state.tz, workspace: state.workspace, role: state.role, archived: state.archived };
    }
    setActor(actor);

    c.set("auth", auth);
    // Accounts, sign-in, own settings and the server itself are in no workspace.
    if (file !== undefined) {
      if (!scope.workspace || !UUID.test(file)) throw new ApiError(404, "not_found", "File not found");
    } else if (!named) return;
    else if (!scope.workspace || named.ref === null) {
      throw new ApiError(404, "not_found", "Workspace not found");
    }
    setWorkspace(scope.workspace.id);
    if (scope.archived && !IN_ARCHIVED.has(`${method} ${named?.rest.replace(/\/$/, "") ?? path}`)) {
      throw new ApiError(409, "workspace_archived", "This workspace is archived");
    }
    c.set(
      "ctx",
      createRequestCtx(
        { db, now, events },
        actor,
        userId,
        scope,
        parseClientId(c.req.header("x-taskboard-client")),
        requestOrigin(c.req.url, c.req.raw.headers, trustProxy),
        auth.kind === "token" ? auth.token.id : undefined,
      ),
    );
  };

  return async (c, next) => {
    const { method, path } = c.req;
    if (method === "OPTIONS") return await next();
    if (isPublicRoute(method, path)) {
      await receiveBody(c, PUBLIC_BODY);
      return await next();
    }
    await signIn(c);
    if (isUpload(method, path)) {
      c.set("signInAgain", () => signIn(c));
      return await next();
    }
    const limit = path.startsWith("/api/v1/auth/") ? ACCOUNT_BODY : API_BODY;
    if (await receiveBody(c, limit)) await signIn(c);
    await next();
  };
}
