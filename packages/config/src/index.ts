import { z } from "zod";

const booleanEnv = (fallback: boolean) =>
  z.preprocess((value) => {
    if (value === undefined || value === "") return fallback;
    if (typeof value !== "string") return value;
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(normalized)) return true;
    if (["0", "false", "no", "off"].includes(normalized)) return false;
    return value;
  }, z.boolean());

const blankToUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

/** Number of reverse-proxy hops to trust (0 = use the socket address; true/1 = one hop). */
const hopCountEnv = z.preprocess((value) => {
  if (value === undefined) return 0;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "") return 0;
    if (["true", "yes", "on"].includes(normalized)) return 1;
    if (["false", "no", "off"].includes(normalized)) return 0;
    return normalized;
  }
  return value;
}, z.coerce.number().int().min(0).max(32));

const optionalString = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(1).optional(),
);

const directoryString = z
  .string()
  .min(1)
  .refine((value) => value === value.trim(), "must not have spaces around it");

const optionalDirectoryString = z.preprocess(
  (value) => (value === "" ? undefined : value),
  directoryString.optional(),
);

const DATABASE_URL_EXAMPLE = "postgres://user:password@host:5432/taskboard";
const DATABASE_URL_MESSAGE = `needs a Postgres address such as ${DATABASE_URL_EXAMPLE}. Versions up to 0.0.7 used SQLite and need a new setup; see the install guide.`;
const DATABASE_URL_INVALID = `must be a Postgres address such as ${DATABASE_URL_EXAMPLE}`;

function isDatabaseUrl(value: string): boolean {
  if (!value || /\s/.test(value)) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") return false;
  return parsed.hostname.length > 0;
}

const databaseUrlSchema = z.string({ error: DATABASE_URL_MESSAGE }).transform((value, ctx) => {
  const trimmed = value.trim();
  if (!trimmed) {
    ctx.addIssue({ code: "custom", message: DATABASE_URL_MESSAGE });
    return z.NEVER;
  }
  if (!isDatabaseUrl(trimmed)) {
    ctx.addIssue({ code: "custom", message: DATABASE_URL_INVALID });
    return z.NEVER;
  }
  return trimmed;
});

const CORS_ORIGIN_EXAMPLE = "http://localhost:4830";

function isCorsOrigin(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.includes(",")) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  return parsed.pathname === "/" || parsed.pathname === "";
}

const corsOriginEnv = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z
    .string()
    .refine(
      isCorsOrigin,
      `must be one http or https origin (no list or path), for example ${CORS_ORIGIN_EXAMPLE}`,
    )
    .transform((value) => new URL(value.trim()).origin)
    .optional(),
);

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFormat = "text" | "json";

export const DEFAULT_APP_NAME = "taskboard";
export const APP_NAME_MAX_LENGTH = 40;

/** Trim, strip one matching pair of surrounding quotes, fall back to the default when empty. */
const appNameEnv = z.preprocess(
  (value) => {
    if (typeof value !== "string") return value;
    let name = value.trim();
    if (name.length >= 2 && (name[0] === '"' || name[0] === "'") && name.at(-1) === name[0]) {
      name = name.slice(1, -1).trim();
    }
    return name === "" ? DEFAULT_APP_NAME : name;
  },
  z
    .string()
    .max(APP_NAME_MAX_LENGTH, `must be at most ${APP_NAME_MAX_LENGTH} characters`)
    .default(DEFAULT_APP_NAME),
);

const optionalText = z.preprocess(
  (value) => (typeof value === "string" ? value.trim() || undefined : value),
  z.string().optional(),
);

const MB = 1024 * 1024;
/** Whole megabytes as bytes; not set means that there is no limit. */
const MEGABYTES = "a whole number of megabytes, 1 or more. Leave it empty for no limit";
const megabytesEnv = z.preprocess(
  blankToUndefined,
  z.coerce
    .number(MEGABYTES)
    .int(MEGABYTES)
    .min(1, MEGABYTES)
    .max(Number.MAX_SAFE_INTEGER / MB, MEGABYTES)
    .transform((value) => value * MB)
    .optional(),
);

function isEndpoint(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol, username, password, search, hash, pathname } = new URL(value);
  return (
    (protocol === "http:" || protocol === "https:") &&
    !username &&
    !password &&
    !search &&
    !hash &&
    pathname === "/"
  );
}

const envSchema = z.object({
  PORT: z.preprocess(blankToUndefined, z.coerce.number().int().min(1).max(65_535).default(4820)),
  HOST: z.string().min(1).default("0.0.0.0"),
  DATABASE_URL: databaseUrlSchema,
  APP_NAME: appNameEnv,
  TASKBOARD_USERNAME: optionalString,
  TASKBOARD_EMAIL: optionalString,
  TASKBOARD_PASSWORD: optionalString,
  TRUST_PROXY: hopCountEnv,
  SECURE_COOKIES: booleanEnv(false),
  CORS_ORIGIN: corsOriginEnv,
  TZ: optionalString,
  /** Built web UI directory; unset means `apps/frontend/dist` if it exists. */
  WEB_DIST: optionalString,
  /** Drizzle migrations directory; unset uses the database package's bundled `drizzle/` folder. */
  MIGRATIONS_DIR: optionalDirectoryString,
  /** Lowest log level to write (default info). */
  LOG_LEVEL: z.preprocess(blankToUndefined, z.enum(["debug", "info", "warn", "error"]).default("info")),
  /** Log format: text for people or json for log collectors (default text). */
  LOG_FORMAT: z.preprocess(blankToUndefined, z.enum(["text", "json"]).default("text")),
  /** Where new files go; not set turns files off. */
  FILE_STORAGE: z.preprocess(blankToUndefined, z.enum(["local", "s3"]).optional()),
  FILES_DIR: optionalDirectoryString,
  S3_BUCKET: optionalText,
  S3_REGION: optionalText,
  S3_ENDPOINT: z.preprocess(
    blankToUndefined,
    z
      .string()
      .trim()
      .refine(
        isEndpoint,
        "must be an http or https address without a path, for example https://s3.example.com",
      )
      .transform((value) => new URL(value).origin)
      .optional(),
  ),
  S3_ACCESS_KEY_ID: optionalText,
  S3_SECRET_ACCESS_KEY: optionalText,
  /** Set it for buckets that are named in the path; that is the default with an S3_ENDPOINT. */
  S3_FORCE_PATH_STYLE: z.preprocess(blankToUndefined, booleanEnv(false).optional()),
  S3_PREFIX: z.preprocess(
    (value) => (typeof value === "string" ? value.trim().replace(/^\/+|\/+$/g, "") : value),
    z
      .string()
      .regex(/^[\w./-]*$/, "use only letters, numbers, dots, dashes, underscores and slashes")
      .refine((value) => !value.split("/").includes(".."), "must not contain ..")
      .default(""),
  ),
  MAX_FILE_SIZE_MB: megabytesEnv,
  WORKSPACE_STORAGE_MB: megabytesEnv,
});

export type FileStorageKind = "local" | "s3";
export type S3Config = {
  bucket: string;
  region: string;
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  /** Empty, or ends with a slash. */
  prefix: string;
};
export type FilesConfig = {
  /** Where new files go; null when files are off. */
  storage: FileStorageKind | null;
  /** Both places can be set, so that files from before a change of `storage` are still found. */
  local: { dir: string } | null;
  s3: S3Config | null;
  /** Null means no limit. */
  maxFileBytes: number | null;
  workspaceBytes: number | null;
};

/** Says what is missing for the chosen storage; a place that is not the chosen one may be left out. */
function filesConfigOf(data: z.infer<typeof envSchema>): FilesConfig {
  if (data.FILE_STORAGE === "local" && !data.FILES_DIR) {
    throw new Error(
      "FILES_DIR: FILE_STORAGE=local needs the folder to keep files in, for example /data/files",
    );
  }
  const needed = ["S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"] as const;
  const absent = needed.filter((name) => !data[name]);
  if (absent.length && (data.FILE_STORAGE === "s3" || data.S3_BUCKET)) {
    throw new Error(`${absent.join(", ")}: needed to keep files in S3`);
  }
  const region = data.S3_REGION ?? "us-east-1";
  return {
    storage: data.FILE_STORAGE ?? null,
    local: data.FILES_DIR ? { dir: data.FILES_DIR } : null,
    s3:
      data.S3_BUCKET && data.S3_ACCESS_KEY_ID && data.S3_SECRET_ACCESS_KEY
        ? {
            bucket: data.S3_BUCKET,
            region,
            endpoint: data.S3_ENDPOINT ?? `https://s3.${region}.amazonaws.com`,
            accessKeyId: data.S3_ACCESS_KEY_ID,
            secretAccessKey: data.S3_SECRET_ACCESS_KEY,
            forcePathStyle: data.S3_FORCE_PATH_STYLE ?? data.S3_ENDPOINT !== undefined,
            prefix: data.S3_PREFIX ? `${data.S3_PREFIX}/` : "",
          }
        : null,
    maxFileBytes: data.MAX_FILE_SIZE_MB ?? null,
    workspaceBytes: data.WORKSPACE_STORAGE_MB ?? null,
  };
}

export type Config = {
  port: number;
  host: string;
  databaseUrl: string;
  appName: string;
  username?: string;
  email?: string;
  password?: string;
  trustProxy: number;
  secureCookies: boolean;
  corsOrigin?: string;
  tz?: string;
  webDist?: string;
  migrationsDir?: string;
  logLevel: LogLevel;
  logFormat: LogFormat;
  files: FilesConfig;
};

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(env)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  const data = parsed.data;
  let files: FilesConfig;
  try {
    files = filesConfigOf(data);
  } catch (err) {
    throw new Error(`Invalid environment configuration: ${err instanceof Error ? err.message : String(err)}`);
  }
  return {
    port: data.PORT,
    host: data.HOST,
    databaseUrl: data.DATABASE_URL,
    appName: data.APP_NAME,
    username: data.TASKBOARD_USERNAME,
    email: data.TASKBOARD_EMAIL,
    password: data.TASKBOARD_PASSWORD,
    trustProxy: data.TRUST_PROXY,
    secureCookies: data.SECURE_COOKIES,
    corsOrigin: data.CORS_ORIGIN,
    tz: data.TZ,
    webDist: data.WEB_DIST,
    migrationsDir: data.MIGRATIONS_DIR,
    logLevel: data.LOG_LEVEL,
    logFormat: data.LOG_FORMAT,
    files,
  };
}

// The user command reads only the settings it needs, so an unrelated invalid setting cannot stop
// it. Paths with spaces around them are refused rather than trimmed, so it never opens a different
// folder than the server.

function folderFromEnv(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  if (value !== value.trim()) throw new Error("MIGRATIONS_DIR: must not have spaces around it");
  return value;
}

export function migrationsDirFromEnv(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  return folderFromEnv(env.MIGRATIONS_DIR);
}

export function databaseUrlFromEnv(env: Record<string, string | undefined> = process.env): string {
  const parsed = databaseUrlSchema.safeParse(env.DATABASE_URL);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`DATABASE_URL: ${issue?.message ?? DATABASE_URL_MESSAGE}`);
  }
  return parsed.data;
}
