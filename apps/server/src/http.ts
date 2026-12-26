import { type Ctx, ServiceError } from "@taskboard/core";
import type { ApiTokenRecord, User } from "@taskboard/platform";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";

export type AuthInfo =
  { kind: "session"; user: User; sessionToken: string } | { kind: "token"; token: ApiTokenRecord };

export type AppEnv = {
  Variables: {
    ctx: Ctx;
    auth: AuthInfo;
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

export function mapError(err: unknown): ErrorMapping {
  if (err instanceof ServiceError) {
    const status: ContentfulStatusCode =
      err.code === "not_found"
        ? 404
        : err.code === "conflict" ||
            err.code === "stale_write" ||
            err.code === "idempotency_conflict" ||
            err.code === "idempotency_gone"
          ? 409
          : err.code === "forbidden"
            ? 403
            : 400;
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
    const values = (c.req.queries(key) ?? [])
      .flatMap((value) => value.split(","))
      .map((value) => value.trim())
      .filter(Boolean);
    if (values.length) raw[key] = values;
    else delete raw[key];
  }
  return schema.parse(raw);
}
