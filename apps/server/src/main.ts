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
import { startReminderLoop } from "./reminders";
import { planStartupAccount } from "./startupAccount";

// Files created beside the database (WAL, lock, backups) must never be readable by other users.
process.umask(0o077);

/** Keeps a restart policy from looping fast on a broken database. Only tests set the variable. */
function pauseBeforeExit(): Promise<void> {
  const ms = Number(process.env.TASKBOARD_TEST_EXIT_PAUSE_MS) || 30_000;
  return new Promise((done) => setTimeout(done, ms));
}

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}

try {
  resolveScryptCost();
} catch (err) {
  console.error(`Invalid TASKBOARD_SCRYPT_COST: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
}

if (config.tz) {
  if (isValidTimezone(config.tz)) {
    process.env.TZ = config.tz;
  } else {
    process.env.TZ = "UTC";
    console.warn(`[server] unknown TZ "${config.tz}"; using UTC`);
  }
}

const dbPath = resolve(config.dataDir, "taskboard.db");
const backupsDir = resolve(config.dataDir, "backups");
mkdirSync(config.dataDir, { recursive: true });

let serverLock: ReturnType<typeof acquireServerLock>;
try {
  serverLock = acquireServerLock(config.dataDir);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}

// Fix modes of files left by older versions and make the backups folder private.
for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}-journal`]) {
  if (!existsSync(file)) continue;
  try {
    chmodSync(file, 0o600);
  } catch (err) {
    console.warn(`[server] could not set mode 0600 on ${file}: ${err instanceof Error ? err.message : err}`);
  }
}
mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
try {
  chmodSync(backupsDir, 0o700);
} catch (err) {
  console.warn(
    `[server] could not set mode 0700 on ${backupsDir}: ${err instanceof Error ? err.message : err}`,
  );
}

if (existsSync(dbPath)) {
  const integrity = checkDbFile(dbPath, { tempRoot: config.dataDir });
  if (!integrity.ok) {
    if (integrity.kind === "io_error") {
      console.warn(
        `[server] could not check database integrity for ${dbPath}: ${integrity.messages.join("; ")}; continuing without the check`,
      );
    } else {
      const newest = newestBackupPath(backupsDir);
      const restoreTarget = newest ?? join(backupsDir, "taskboard-YYYYmmdd-HHMMSS.db.gz");
      console.error(
        `[server] database integrity check failed for ${dbPath}: ${integrity.messages.join("; ")}\n` +
          `[server] backups directory: ${backupsDir} (newest backup: ${newest ?? "none"})\n` +
          `[server] restore with: scripts/restore.sh ${restoreTarget}\n` +
          `[server] refusing to start without modifying anything; waiting 30s before exiting`,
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
  console.error(
    `[server] could not prepare the pre-migration backup, refusing to migrate: ${
      err instanceof Error ? err.message : err
    }`,
  );
  serverLock.release();
  process.exit(1);
}
if (preMigrationBackup) {
  console.log(`[server] pending migrations: wrote pre-migration backup ${preMigrationBackup}`);
}

let db: ReturnType<typeof openDb>;
try {
  db = openDb(dbPath, migrationsFolder ? { migrationsFolder } : {});
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  if (preMigrationBackup) {
    console.error(
      `[server] database migration failed: ${message}\n` +
        `[server] pre-migration backup: ${preMigrationBackup}\n` +
        `[server] restore with: scripts/restore.sh ${preMigrationBackup}`,
    );
    try {
      const removed = await pruneOldPreMigrationBackups(config.dataDir, preMigrationBackup);
      if (removed.length > 0) {
        console.log(`[backup] removed ${removed.length} older pre-migration backup(s)`);
      }
    } catch (pruneErr) {
      console.warn(
        `[backup] could not remove old pre-migration backups: ${
          pruneErr instanceof Error ? pruneErr.message : pruneErr
        }`,
      );
    }
    console.error("[server] waiting 30s before exiting");
    serverLock.release();
    await pauseBeforeExit();
    process.exit(1);
  }
  console.error(`[server] database startup failed: ${message}`);
  serverLock.release();
  process.exit(1);
}
if (preMigrationBackup) {
  try {
    const removed = await pruneOldPreMigrationBackups(config.dataDir, preMigrationBackup);
    if (removed.length > 0) {
      console.log(`[backup] removed ${removed.length} older pre-migration backup(s)`);
    }
  } catch (err) {
    console.warn(
      `[backup] could not remove old pre-migration backups: ${err instanceof Error ? err.message : err}`,
    );
  }
}

const existingUser = db.select({ id: users.id }).from(users).limit(1).get();
const accountPlan = planStartupAccount({
  hasUser: Boolean(existingUser),
  username: config.username,
  password: config.password,
});
if (accountPlan.kind === "invalid") {
  console.error(accountPlan.message);
  closeDb(db);
  process.exit(1);
}
let setupCode: string | undefined;
if (accountPlan.kind === "bootstrap") {
  try {
    await bootstrapUser(db, { username: accountPlan.username, password: accountPlan.password });
    console.log(`[auth] bootstrapped user "${accountPlan.username}"`);
  } catch (err) {
    console.error(`[auth] could not bootstrap user: ${err instanceof Error ? err.message : err}`);
    closeDb(db);
    process.exit(1);
  }
} else if (accountPlan.kind === "setup") {
  setupCode = generateSetupCode();
  console.log(
    `[auth] No account yet. Open taskboard in your browser and create it with this setup code:\n\n  ${setupCode}\n`,
  );
}

const defaultWebDist = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "frontend", "dist");
const webDist = config.webDist ?? defaultWebDist;
const hasWebUi = existsSync(join(webDist, "index.html"));
if (!hasWebUi) console.warn(`[web] no built web UI at ${webDist}; serving the API only`);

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
  console.log(`taskboard listening on http://${config.host}:${info.port}`);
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
  console.log(`[server] ${signal} received, shutting down`);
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
  console.error("[server] unhandled rejection", reason);
  stopReminders();
  void stopBackups();
  closeDatabase();
  process.exit(1);
});
process.on("uncaughtException", (err) => {
  console.error("[server] uncaught exception", err);
  stopReminders();
  void stopBackups();
  closeDatabase();
  process.exit(1);
});
