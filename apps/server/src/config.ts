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

/** Number of reverse-proxy hops to trust (0 = use the socket address; true/1 = one hop). */
const hopCountEnv = z.preprocess((value) => {
  if (value === undefined || value === "") return 0;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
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

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65_535).default(4820),
  HOST: z.string().min(1).default("0.0.0.0"),
  DATA_DIR: z.string().min(1).default("./data"),
  APP_NAME: appNameEnv,
  TASKBOARD_USERNAME: optionalString,
  TASKBOARD_PASSWORD: optionalString,
  TRUST_PROXY: hopCountEnv,
  SECURE_COOKIES: booleanEnv(false),
  CORS_ORIGIN: z.preprocess((value) => (value === "" ? undefined : value), z.string().url().optional()),
  TZ: optionalString,
  /** Built web UI directory; unset means the package's `../frontend/dist` if it exists. */
  WEB_DIST: optionalString,
  /** Drizzle migrations directory; unset uses the database package's bundled `drizzle/` folder. */
  MIGRATIONS_DIR: optionalString,
  /** Built-in backup interval in hours; 0 disables them (default 24). */
  BACKUP_INTERVAL_HOURS: z.preprocess(
    (value) => (value === undefined || value === "" ? undefined : value),
    z.coerce.number().min(0).default(24),
  ),
  /** Built-in backups to keep (default 30). */
  BACKUP_KEEP: z.preprocess(
    (value) => (value === undefined || value === "" ? undefined : value),
    z.coerce.number().int().min(1).default(30),
  ),
});

export type Config = {
  port: number;
  host: string;
  dataDir: string;
  appName: string;
  username?: string;
  password?: string;
  trustProxy: number;
  secureCookies: boolean;
  corsOrigin?: string;
  tz?: string;
  webDist?: string;
  migrationsDir?: string;
  backupIntervalHours: number;
  backupKeep: number;
};

export type StartupAccountPlan =
  | { kind: "existing" }
  | { kind: "bootstrap"; username: string; password: string }
  | { kind: "setup" }
  | { kind: "invalid"; message: string };

/** What startup does with the account given whether one exists and the optional env credentials. */
export function planStartupAccount(input: {
  hasUser: boolean;
  username?: string;
  password?: string;
}): StartupAccountPlan {
  if (input.hasUser) return { kind: "existing" };
  const hasUsername = Boolean(input.username);
  const hasPassword = Boolean(input.password);
  if (hasUsername && hasPassword) {
    return {
      kind: "bootstrap",
      username: input.username as string,
      password: input.password as string,
    };
  }
  if (hasUsername || hasPassword) {
    return {
      kind: "invalid",
      message:
        "Set both TASKBOARD_USERNAME and TASKBOARD_PASSWORD to create the account from .env, or set neither to use the browser setup code.",
    };
  }
  return { kind: "setup" };
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(env)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  const data = parsed.data;
  return {
    port: data.PORT,
    host: data.HOST,
    dataDir: data.DATA_DIR,
    appName: data.APP_NAME,
    username: data.TASKBOARD_USERNAME,
    password: data.TASKBOARD_PASSWORD,
    trustProxy: data.TRUST_PROXY,
    secureCookies: data.SECURE_COOKIES,
    corsOrigin: data.CORS_ORIGIN,
    tz: data.TZ,
    webDist: data.WEB_DIST,
    migrationsDir: data.MIGRATIONS_DIR,
    backupIntervalHours: data.BACKUP_INTERVAL_HOURS,
    backupKeep: data.BACKUP_KEEP,
  };
}
