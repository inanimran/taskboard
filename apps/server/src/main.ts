import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { loadConfig } from "@taskboard/config";
import { acquireServerLock, checkDbFile, closeDb, isValidTimezone, openDb, users } from "@taskboard/core";
import { bootstrapUser, generateSetupCode, resolveScryptCost } from "@taskboard/platform";
import { createApp } from "./app";
import {
  newestBackupPath,
  preparePreMigrationBackup,
  pruneOldPreMigrationBackups,
  startBackupLoop,
} from "./backups";
import { EventHub } from "./events";
import { configureLogging, log } from "./log";
import { startReminderLoop } from "./reminders";
import { planStartupAccount } from "./startupAccount";

// Files created beside the database (WAL, lock, backups) must never be readable by other users.
process.umask(0o077);

/** Keeps a restart policy from looping fast on a broken database. Only tests set the variable. */
function pauseBeforeExit(): Promise<void> {
  const ms = Number(process.env.TASKBOARD_TEST_EXIT_PAUSE_MS) || 30_000;
  return new Promise((done) => setTimeout(done, ms));
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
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
  if (isValidTimezone(config.tz)) {
    process.env.TZ = config.tz;
  } else {
    process.env.TZ = "UTC";
    log.warn({ component: "server" }, `unknown TZ ${JSON.stringify(config.tz)}; using UTC`);
  }
}

const dbPath = resolve(config.dataDir, "taskboard.db");
const backupsDir = resolve(config.dataDir, "backups");
mkdirSync(config.dataDir, { recursive: true });

let serverLock: ReturnType<typeof acquireServerLock>;
try {
  serverLock = acquireServerLock(config.dataDir);
} catch (err) {
  log.error({ component: "server" }, errorMessage(err));
  process.exit(1);
}

// Fix modes of files left by older versions and make the backups folder private.
for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}-journal`]) {
  if (!existsSync(file)) continue;
  try {
    chmodSync(file, 0o600);
  } catch (err) {
    log.warn({ component: "server", err }, `could not set mode 0600 on ${file}`);
  }
}
mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
try {
  chmodSync(backupsDir, 0o700);
} catch (err) {
  log.warn({ component: "server", err }, `could not set mode 0700 on ${backupsDir}`);
}

if (existsSync(dbPath)) {
  const integrity = checkDbFile(dbPath, { tempRoot: config.dataDir });
  if (!integrity.ok) {
    if (integrity.kind === "io_error") {
      log.warn(
        { component: "server" },
        `could not check database integrity for ${dbPath}: ${integrity.messages.join("; ")}; continuing without the check`,
      );
    } else {
      const newest = newestBackupPath(backupsDir);
      const restoreTarget = newest ?? join(backupsDir, "taskboard-YYYYmmdd-HHMMSS.db.gz");
      log.error(
        { component: "server" },
        `database integrity check failed for ${dbPath}: ${integrity.messages.join("; ")}\n` +
          `backups directory: ${backupsDir} (newest backup: ${newest ?? "none"})\n` +
          `restore with: scripts/restore.sh ${restoreTarget}\n` +
          `refusing to start without modifying anything; waiting 30s before exiting`,
      );
      await pauseBeforeExit();
      process.exit(1);
    }
  }
}

const migrationsFolder = config.migrationsDir;
let preMigrationBackup: string | null = null;
try {
  preMigrationBackup = await preparePreMigrationBackup({
    dataDir: config.dataDir,
    dbPath,
    ...(migrationsFolder ? { migrationsFolder } : {}),
  });
} catch (err) {
  log.error({ component: "server", err }, "could not prepare the pre-migration backup, refusing to migrate");
  serverLock.release();
  process.exit(1);
}
if (preMigrationBackup) {
  log.info({ component: "server" }, `pending migrations: wrote pre-migration backup ${preMigrationBackup}`);
}

let db: ReturnType<typeof openDb>;
try {
  db = openDb(dbPath, migrationsFolder ? { migrationsFolder } : {});
} catch (err) {
  if (preMigrationBackup) {
    log.error(
      { component: "server", err },
      `database migration failed\n` +
        `pre-migration backup: ${preMigrationBackup}\n` +
        `restore with: scripts/restore.sh ${preMigrationBackup}`,
    );
    try {
      const removed = await pruneOldPreMigrationBackups(config.dataDir, preMigrationBackup);
      if (removed.length > 0) {
        log.info({ component: "backup" }, `removed ${removed.length} older pre-migration backup(s)`);
      }
    } catch (pruneErr) {
      log.warn({ component: "backup", err: pruneErr }, "could not remove old pre-migration backups");
    }
    log.error({ component: "server" }, "waiting 30s before exiting");
    serverLock.release();
    await pauseBeforeExit();
    process.exit(1);
  }
  log.error({ component: "server", err }, "database startup failed");
  serverLock.release();
  process.exit(1);
}
if (preMigrationBackup) {
  try {
    const removed = await pruneOldPreMigrationBackups(config.dataDir, preMigrationBackup);
    if (removed.length > 0) {
      log.info({ component: "backup" }, `removed ${removed.length} older pre-migration backup(s)`);
    }
  } catch (err) {
    log.warn({ component: "backup", err }, "could not remove old pre-migration backups");
  }
}

const existingUser = db.select({ id: users.id }).from(users).limit(1).get();
const accountPlan = planStartupAccount({
  hasUser: Boolean(existingUser),
  username: config.username,
  password: config.password,
});
if (accountPlan.kind === "invalid") {
  log.error({ component: "server" }, accountPlan.message);
  closeDb(db);
  process.exit(1);
}
let setupCode: string | undefined;
if (accountPlan.kind === "bootstrap") {
  try {
    await bootstrapUser(db, { username: accountPlan.username, password: accountPlan.password });
    log.info({ component: "auth" }, `bootstrapped user ${JSON.stringify(accountPlan.username)}`);
  } catch (err) {
    log.error({ component: "auth" }, `could not bootstrap user: ${errorMessage(err)}`);
    closeDb(db);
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
const app = createApp({
  db,
  events,
  secureCookies: config.secureCookies,
  trustProxy: config.trustProxy,
  corsOrigin: config.corsOrigin,
  appName: config.appName,
  ...(setupCode ? { setupCode } : {}),
  ...(hasWebUi ? { webDist } : {}),
});

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  log.info({ component: "server" }, `taskboard listening on http://${config.host}:${info.port}`);
});
const stopReminders = startReminderLoop({ db, now: () => new Date(), events });
const stopBackups = startBackupLoop({
  dataDir: config.dataDir,
  intervalHours: config.backupIntervalHours,
  keep: config.backupKeep,
});

let shuttingDown = false;
let dbClosed = false;
function closeDatabase() {
  if (dbClosed) return;
  dbClosed = true;
  closeDb(db);
  serverLock.release();
}

function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ component: "server" }, `${signal} received, shutting down`);
  stopReminders();
  const backupsStopped = stopBackups();
  server.close(() => {
    void backupsStopped.finally(() => {
      closeDatabase();
      process.exit(0);
    });
  });
  events.closeAll();
  if ("closeAllConnections" in server) server.closeAllConnections();
  setTimeout(() => {
    closeDatabase();
    process.exit(0);
  }, 5_000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("unhandledRejection", (reason) => {
  log.error({ component: "server", err: reason }, "unhandled rejection");
  stopReminders();
  void stopBackups();
  closeDatabase();
  process.exit(1);
});
process.on("uncaughtException", (err) => {
  log.error({ component: "server", err }, "uncaught exception");
  stopReminders();
  void stopBackups();
  closeDatabase();
  process.exit(1);
});
