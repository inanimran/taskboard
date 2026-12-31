import { type Ctx, dbErrorCode, ServiceError, type ServiceErrorCode } from "@taskboard/core";
import type { ApiTokenRecord, User } from "@taskboard/platform";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";

export type AuthInfo =
  | { kind: "session"; user: User; sessionToken: string }
  | { kind: "token"; token: ApiTokenRecord & { workspaceId: string } };

export type AppEnv = {
  Variables: {
    /** Only below /workspaces/:workspace; elsewhere there is none. */
    ctx: Ctx;
    auth: AuthInfo;
    /** Looks at the sign-in once more; only for a route that reads its body itself. */
    signInAgain: () => Promise<void>;
  };
};

export class ApiError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export type ErrorMapping = {
  status: ContentfulStatusCode;
  code: string;
  message: string;
  details?: unknown;
};

const USER_INPUT_DATABASE_ERRORS: Record<string, string> = {
  "22021": "Text must not contain NUL characters",
  "22P05": "Text must not contain NUL characters",
  "22003": "Number is out of range",
  "22007": "Invalid date or time",
  "22008": "Invalid date or time",
  "22009": "Invalid date or time",
};

/** Failures that pass: the connection is gone, or `tx` gave up on a change others kept blocking. */
const TEMPORARY_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "57P01",
  "57P02",
  "57P03",
  "25P03",
  "53300",
  "40001",
  "40P01",
  "55P03",
]);

function databaseErrorDetails(err: unknown): { codes: Set<string>; messages: string[] } {
  const codes = new Set<string>();
  const messages: string[] = [];
  const seen = new Set<unknown>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    const record = value as { code?: unknown; message?: unknown; cause?: unknown; errors?: unknown };
    if (typeof record.code === "string") codes.add(record.code);
    if (typeof record.message === "string") messages.push(record.message);
    if (record.cause !== undefined) visit(record.cause);
    if (Array.isArray(record.errors)) {
      for (const item of record.errors) visit(item);
    }
  };
  visit(err);
  const primary = dbErrorCode(err);
  if (primary) codes.add(primary);
  return { codes, messages };
}

export function databaseErrorInfo(err: unknown): { status: 400 | 503; code: string; message: string } | null {
  const { codes, messages } = databaseErrorDetails(err);
  for (const code of codes) {
    const invalidMessage = USER_INPUT_DATABASE_ERRORS[code];
    if (invalidMessage) return { status: 400, code: "invalid", message: invalidMessage };
  }
  if (
    [...codes].some((code) => code.startsWith("08") || TEMPORARY_ERROR_CODES.has(code)) ||
    messages.some((message) => /connection terminated|timeout exceeded when trying to connect/i.test(message))
  ) {
    return { status: 503, code: "unavailable", message: "Database is not available right now" };
  }
  return null;
}

const SERVICE_ERROR_STATUS: Partial<Record<ServiceErrorCode, ContentfulStatusCode>> = {
  invalid_credentials: 401,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  workspace_archived: 409,
  stale_write: 409,
  idempotency_conflict: 409,
  idempotency_gone: 409,
  files_off: 409,
  too_large: 413,
  busy: 429,
  unavailable: 503,
  storage_full: 507,
};

export function mapError(err: unknown): ErrorMapping {
  if (err instanceof ServiceError) {
    const status = SERVICE_ERROR_STATUS[err.code] ?? 400;
    return { status, code: err.code, message: err.message, details: err.details };
  }
  if (err instanceof ApiError) {
    return { status: err.status, code: err.code, message: err.message, details: err.details };
  }
  if (err instanceof z.ZodError) {
    const first = err.issues[0];
    return {
      status: 400,
      code: "invalid",
      message: first?.message ?? "Invalid request",
      details: {
        issues: err.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
    };
  }
  const databaseError = databaseErrorInfo(err);
  if (databaseError) return databaseError;
  return { status: 500, code: "internal_error", message: "Internal server error" };
}

export function errorBody(mapping: ErrorMapping): {
  error: { code: string; message: string; details?: unknown };
} {
  return {
    error: {
      code: mapping.code,
      message: mapping.message,
      ...(mapping.details !== undefined ? { details: mapping.details } : {}),
    },
  };
}

/** Requires a browser session cookie; bearer tokens are refused for account-level operations. */
export function requireSession(c: Context<AppEnv>): Extract<AuthInfo, { kind: "session" }> {
  const auth = c.get("auth");
  if (auth.kind !== "session") {
    throw new ApiError(403, "forbidden", "This endpoint requires a browser session login");
  }
  return auth;
}

/** Optional Idempotency-Key header for creates: 1 to 100 characters when present. */
export function parseIdempotencyKey(c: Context<AppEnv>): string | undefined {
  const key = c.req.header("idempotency-key");
  if (key === undefined) return undefined;
  if (key.length < 1 || key.length > 100) {
    throw new ApiError(400, "invalid", "Idempotency-Key must be 1 to 100 characters");
  }
  return key;
}

export async function parseJson(c: Context<AppEnv>): Promise<unknown> {
  const mediaType = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (mediaType && mediaType !== "application/json") {
    throw new ApiError(415, "unsupported_media_type", "Content-Type must be application/json");
  }
  const text = await c.req.text();
  if (!text.trim()) return {};
  if (mediaType !== "application/json") {
    throw new ApiError(415, "unsupported_media_type", "Content-Type must be application/json");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(400, "invalid_json", "Request body must be valid JSON");
  }
}

export async function parseBody<T extends z.ZodType>(c: Context<AppEnv>, schema: T): Promise<z.infer<T>> {
  return schema.parse(await parseJson(c));
}

type QueryTransforms = {
  /** Query keys where the literal string "null" means null. */
  nullable?: string[];
  /** Repeatable/comma-separated query keys, exposed as a list of non-empty strings. */
  lists?: string[];
  /** List query keys that fail with 400 when present but empty. */
  nonEmpty?: string[];
};

export function parseQuery<T extends z.ZodType>(
  c: Context<AppEnv>,
  schema: T,
  transforms: QueryTransforms = {},
): z.infer<T> {
  const raw: Record<string, unknown> = { ...c.req.query() };
  for (const key of transforms.nullable ?? []) {
    if (raw[key] === "null") raw[key] = null;
  }
  for (const key of transforms.lists ?? []) {
    const queries = c.req.queries(key);
    const values = (queries ?? [])
      .flatMap((value) => value.split(","))
      .map((value) => value.trim())
      .filter(Boolean);
    if (values.length) raw[key] = values;
    else if (queries !== undefined && transforms.nonEmpty?.includes(key)) {
      throw new ApiError(400, "invalid", `${key}: cannot be empty`);
    } else delete raw[key];
  }
  return schema.parse(raw);
}
