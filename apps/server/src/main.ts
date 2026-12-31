import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { loadConfig } from "@taskboard/config";
import {
  acquireServerLock,
  closeDb,
  type Db,
  type FileStore,
  isValidTimezone,
  openDb,
  users,
} from "@taskboard/core";
import { bootstrapUser, generateSetupCode, resolveScryptCost } from "@taskboard/platform";
import { createApp } from "./app";
import { EventHub } from "./events";
import { openFiles } from "./files";
import { configureLogging, log, withoutRequest } from "./log";
import { startReminderLoop } from "./reminders";
import { planStartupAccount } from "./startupAccount";

/** Keeps a restart policy from looping fast on a broken database. Only tests set the variable. */
function pauseBeforeExit(): Promise<void> {
  const ms = Number(process.env.TASKBOARD_TEST_EXIT_PAUSE_MS) || 30_000;
  return new Promise((done) => setTimeout(done, ms));
}

const DATABASE_WAIT_MS = 60_000;
const DATABASE_RETRY_MS = 500;

/** Only tests set the variable, so a connection timeout test does not take a minute. */
function databaseWaitMs(): number {
  const raw = Number(process.env.TASKBOARD_TEST_DATABASE_WAIT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DATABASE_WAIT_MS;
}

/** Only tests set the variable, so the second-server refusal test does not wait 15 seconds. */
function serverLockWaitMs(): number {
  const raw = Number(process.env.TASKBOARD_TEST_LOCK_WAIT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : 15_000;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function errorCodes(err: unknown): string[] {
  const codes: string[] = [];
  const seen = new Set<unknown>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    const record = value as { code?: unknown; cause?: unknown; errors?: unknown };
    if (typeof record.code === "string") codes.push(record.code);
    if (record.cause !== undefined) visit(record.cause);
    if (Array.isArray(record.errors)) {
      for (const item of record.errors) visit(item);
    }
  };
  visit(err);
  return codes;
}

function errorMessages(err: unknown): string[] {
  const messages: string[] = [];
  const seen = new Set<unknown>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    const record = value as { message?: unknown; cause?: unknown; errors?: unknown };
    if (typeof record.message === "string") messages.push(record.message);
    if (record.cause !== undefined) visit(record.cause);
    if (Array.isArray(record.errors)) {
      for (const item of record.errors) visit(item);
    }
  };
  visit(err);
  return messages;
}

const TRANSIENT_DATABASE_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "57P03"]);

function isTransientDatabaseError(err: unknown): boolean {
  if (errorCodes(err).some((code) => TRANSIENT_DATABASE_CODES.has(code))) return true;
  return errorMessages(err).some((message) =>
    /database system is (still )?starting up|starting up|connection refused/i.test(message),
  );
}

function redactDatabaseUrl(text: string, databaseUrl: string): string {
  let out = text
    .replace(/\nparams:[\s\S]*$/, "")
    .replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "[database url]")
    .replace(/(\bpassword\s*=\s*)(?:'(?:[^'\\]|\\.)*'|\S+)/gi, "$1[redacted]");
  try {
    const parsed = new URL(databaseUrl);
    const password = decodeURIComponent(parsed.password);
    if (password) out = out.split(password).join("[redacted]");
  } catch {
    // A malformed URL is refused earlier and never logged.
  }
  return out;
}

const databaseName = (databaseUrl: string): string => {
  try {
    return decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ""));
  } catch {
    return "";
  }
};

class DatabaseWaitTimeoutError extends Error {
  constructor() {
    super("timed out waiting for the database to accept connections");
    this.name = "DatabaseWaitTimeoutError";
  }
}

function describeDatabaseError(err: unknown, databaseUrl: string): string {
  if (err instanceof DatabaseWaitTimeoutError) {
    return "cannot reach the database: timed out waiting for it to accept connections (check DATABASE_URL)";
  }
  const codes = errorCodes(err);
  const messages = errorMessages(err);
  const text = messages.join("\n");
  if (text.includes("another taskboard server is already using this database")) {
    return "another taskboard server is already using this database";
  }
  if (codes.includes("28P01") || codes.includes("28000")) {
    return "cannot connect to the database: password authentication failed (check DATABASE_URL)";
  }
  if (codes.includes("3D000")) {
    const name = databaseName(databaseUrl);
    return `cannot connect to the database: database${name ? ` "${name}"` : ""} does not exist; create it first`;
  }
  if (codes.includes("42501")) {
    return "cannot connect to the database: the database user has no permission for it";
  }
  const detail = messages[0] ?? errorMessage(err);
  return `cannot connect to the database: ${redactDatabaseUrl(detail, databaseUrl)}`;
}

function delay(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

async function acquireLockWithPatience(
  databaseUrl: string,
  onLost: () => void,
): Promise<Awaited<ReturnType<typeof acquireServerLock>>> {
  const deadline = Date.now() + databaseWaitMs();
  let waitingLogged = false;
  for (;;) {
    try {
      return await acquireServerLock(databaseUrl, { onLost, timeoutMs: serverLockWaitMs() });
    } catch (err) {
      if (!isTransientDatabaseError(err)) throw err;
      if (!waitingLogged) {
        log.warn({ component: "server" }, "waiting for the database to accept connections...");
        waitingLogged = true;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new DatabaseWaitTimeoutError();
      await delay(Math.min(DATABASE_RETRY_MS, remaining));
    }
  }
}

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig();
} catch (err) {
  configureLogging({
    level: "error",
    format: process.env.LOG_FORMAT === "json" ? "json" : "text",
  });
  log.error({ component: "server" }, errorMessage(err));
  process.exit(1);
}
configureLogging({ level: config.logLevel, format: config.logFormat });

try {
  resolveScryptCost();
} catch (err) {
  log.error({ component: "server" }, `Invalid TASKBOARD_SCRYPT_COST: ${errorMessage(err)}`);
  process.exit(1);
}

if (config.tz) {
  const tz = config.tz.trim();
  if (isValidTimezone(tz)) {
    process.env.TZ = tz;
  } else {
    process.env.TZ = "UTC";
    log.warn({ component: "server" }, `unknown TZ ${JSON.stringify(config.tz)}; using UTC`);
  }
}

// Before the database, so that nothing is changed when the folder for files is not right.
let files: FileStore;
try {
  files = await openFiles(config.files);
} catch (err) {
  log.error({ component: "files" }, errorMessage(err));
  process.exit(1);
}

let shutdown: ((signal: string, exitCode: number) => Promise<void>) | undefined;
let serverLock: Awaited<ReturnType<typeof acquireServerLock>>;
try {
  serverLock = await acquireLockWithPatience(config.databaseUrl, () => {
    withoutRequest(() => {
      log.error(
        { component: "server" },
        "lost the server lock on the database; another server may be using it, shutting down",
      );
      if (shutdown) void shutdown("database lock lost", 1);
      else process.exit(1);
    });
  });
} catch (err) {
  log.error({ component: "server" }, describeDatabaseError(err, config.databaseUrl));
  process.exit(1);
}

const onPoolError = (err: Error) => {
  withoutRequest(() => log.warn({ component: "server", err }, "database pool error"));
};

let db: Db;
try {
  db = await openDb(config.databaseUrl, {
    ...(config.migrationsDir ? { migrationsFolder: config.migrationsDir } : {}),
    onPoolError,
  });
} catch (err) {
  const message = redactDatabaseUrl(errorMessage(err), config.databaseUrl);
  log.error({ component: "server" }, `database startup failed: ${message}; nothing was changed`);
  await serverLock.release().catch(() => {});
  log.error({ component: "server" }, "waiting 30s before exiting");
  await pauseBeforeExit();
  process.exit(1);
}

async function failStartupAfterOpen(err: unknown): Promise<never> {
  const message = redactDatabaseUrl(errorMessage(err), config.databaseUrl);
  log.error({ component: "server" }, `database startup failed: ${message}; nothing was changed`);
  await closeDb(db).catch(() => {});
  await serverLock.release().catch(() => {});
  log.error({ component: "server" }, "waiting 30s before exiting");
  await pauseBeforeExit();
  process.exit(1);
}

const existingUser = await (async () => {
  try {
    return (await db.select({ id: users.id }).from(users).limit(1))[0];
  } catch (err) {
    return await failStartupAfterOpen(err);
  }
})();
const accountPlan = planStartupAccount({
  hasUser: Boolean(existingUser),
  username: config.username,
  email: config.email,
  password: config.password,
});
if (accountPlan.kind === "invalid") {
  log.error({ component: "server" }, accountPlan.message);
  await closeDb(db).catch(() => {});
  await serverLock.release().catch(() => {});
  process.exit(1);
}
let setupCode: string | undefined;
if (accountPlan.kind === "bootstrap") {
  try {
    await bootstrapUser(db, {
      username: accountPlan.username,
      email: accountPlan.email,
      password: accountPlan.password,
    });
    log.info({ component: "auth" }, `bootstrapped user ${JSON.stringify(accountPlan.username)}`);
  } catch (err) {
    log.error({ component: "auth" }, `could not bootstrap user: ${errorMessage(err)}`);
    await closeDb(db).catch(() => {});
    await serverLock.release().catch(() => {});
    process.exit(1);
  }
} else if (accountPlan.kind === "setup") {
  setupCode = generateSetupCode();
  const setupLog = log.child({}, { level: "info" });
  setupLog.info(
    `No account yet. Open taskboard in your browser and create it with this setup code:\n\n  ${setupCode}\n`,
  );
}

const defaultWebDist = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "frontend", "dist");
const webDist = config.webDist ?? defaultWebDist;
const hasWebUi = existsSync(join(webDist, "index.html"));
if (!hasWebUi) log.warn({ component: "web" }, `no built web UI at ${webDist}; serving the API only`);

const events = new EventHub();
const app = await (async () => {
  try {
    return await createApp({
      db,
      events,
      files,
      secureCookies: config.secureCookies,
      trustProxy: config.trustProxy,
      corsOrigin: config.corsOrigin,
      appName: config.appName,
      ...(setupCode ? { setupCode } : {}),
      ...(hasWebUi ? { webDist } : {}),
    });
  } catch (err) {
    return await failStartupAfterOpen(err);
  }
})();

type TrackedConnection = object & {
  end(): unknown;
  once(event: "close", listener: () => void): unknown;
};
const connections = new Set<TrackedConnection>();
const activeRequests = new WeakMap<TrackedConnection, number>();
let shuttingDown = false;

const server = serve(
  {
    fetch: (request, env) => {
      if (shuttingDown) {
        return new Response(
          JSON.stringify({ error: { code: "unavailable", message: "Server is shutting down" } }),
          {
            status: 503,
            headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
          },
        );
      }
      return app.fetch(request, env);
    },
    port: config.port,
    hostname: config.host,
    // Node must not end a large upload that is still arriving, so `body.ts` watches every body instead.
    // A request that is answered without reading its body gets half a second for the rest of it.
    serverOptions: { headersTimeout: 20_000, requestTimeout: 0 },
  },
  (info) => {
    log.info({ component: "server" }, `taskboard listening on http://${config.host}:${info.port}`);
  },
);
server.on("connection", (socket) => {
  const connection = socket as unknown as TrackedConnection;
  connections.add(connection);
  connection.once("close", () => connections.delete(connection));
});
// Runs before the adaptor's listener: tracks running requests and closes keep-alive connections
// once their last request finishes during shutdown.
server.prependListener("request", (req, res) => {
  const connection = req.socket as unknown as TrackedConnection;
  activeRequests.set(connection, (activeRequests.get(connection) ?? 0) + 1);
  if (shuttingDown) res.setHeader("Connection", "close");
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    const remaining = (activeRequests.get(connection) ?? 1) - 1;
    if (remaining > 0) {
      activeRequests.set(connection, remaining);
      return;
    }
    activeRequests.delete(connection);
    if (shuttingDown) connection.end();
  };
  res.once("finish", done);
  res.once("close", done);
});
const stopReminders = startReminderLoop({ db, now: () => new Date(), events, files });

const SHUTDOWN_FORCE_CLOSE_MS = 4_000;
let dbClosed = false;
async function closeDatabase(): Promise<void> {
  if (dbClosed) return;
  dbClosed = true;
  try {
    await closeDb(db);
  } finally {
    await serverLock.release();
  }
}

function closeIdleConnections(): void {
  if ("closeIdleConnections" in server) server.closeIdleConnections();
  for (const connection of connections) {
    if (!activeRequests.has(connection)) connection.end();
  }
}

async function shutdownServer(signal: string, exitCode: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ component: "server" }, `${signal} received, shutting down`);
  const serverClosed = new Promise<void>((done) => {
    server.close(() => done());
  });
  events.closeAll();
  files.stop();
  closeIdleConnections();
  const forceTimer = setTimeout(() => {
    if ("closeAllConnections" in server) server.closeAllConnections();
  }, SHUTDOWN_FORCE_CLOSE_MS);
  forceTimer.unref?.();
  const work = (async () => {
    await stopReminders();
    await new Promise<void>((done) => setImmediate(done));
    closeIdleConnections();
    await serverClosed;
    await closeDatabase();
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      work,
      new Promise<void>((_, reject) => {
        timer = setTimeout(() => reject(new Error("shutdown timed out")), 5_000);
      }),
    ]);
  } catch (err) {
    log.error({ component: "server", err }, "shutdown failed");
  } finally {
    if (timer) clearTimeout(timer);
    clearTimeout(forceTimer);
  }
  process.exit(exitCode);
}
shutdown = shutdownServer;

process.on("SIGINT", () => void shutdownServer("SIGINT", 0));
process.on("SIGTERM", () => void shutdownServer("SIGTERM", 0));
process.on("unhandledRejection", (reason) => {
  log.error({ component: "server", err: reason }, "unhandled rejection");
  void shutdownServer("unhandled rejection", 1);
});
process.on("uncaughtException", (err) => {
  log.error({ component: "server", err }, "uncaught exception");
  void shutdownServer("uncaught exception", 1);
});
