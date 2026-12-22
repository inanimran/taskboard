import { randomBytes } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  type Dirent,
  existsSync,
  readdirSync,
  statfsSync,
  statSync,
} from "node:fs";
import { chmod, mkdir, open, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { backupDb, checkDbCopyFile } from "@taskboard/core";
import { databaseStateFingerprint, hasPendingMigrations } from "@taskboard/core/db";

export const DEFAULT_BACKUP_INTERVAL_HOURS = 24;
export const DEFAULT_BACKUP_KEEP = 30;

const HOUR_MS = 60 * 60_000;
const BACKUP_CHECK_INTERVAL_MS = HOUR_MS;
const INITIAL_BACKUP_DELAY_MS = 1_000;
/** Clock-skew slack: names stamped this far ahead of the local clock count as future-dated. */
const FUTURE_TOLERANCE_MS = 5 * 60_000;
const DUE_SLACK_MS = 60_000;
const BACKUP_NAME_RE = /^taskboard-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.db\.gz$/;
const PRE_MIGRATION_BACKUP_NAME_RE =
  /^taskboard-pre-migration-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.db\.gz$/;
const TEMP_NAME_RE = /^\.taskboard-backup-\d+-[0-9a-f]{12}\.(?:db(?:-(?:wal|shm|journal))?|gz\.tmp)$/;

export type BackupManagerOptions = {
  dataDir: string;
  intervalHours: number;
  keep: number;
  /** Injectable clock; defaults to the system clock. */
  now?: () => Date;
};

export type BackupCheckOutcome = { created: string | null; removed: string[] };

/** Whether `name` has the exact `taskboard-YYYYmmdd-HHMMSS.db.gz` backup name backup.sh writes. */
export function isBackupFileName(name: string): boolean {
  return BACKUP_NAME_RE.test(name);
}

/** The UTC instant encoded in a backup file name, or null when the name is not a real timestamp. */
export function backupTimestamp(name: string): Date | null {
  const match = BACKUP_NAME_RE.exec(name);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second
  ) {
    return null;
  }
  return date;
}

/** Formats a backup name the same way `scripts/backup.sh` does (UTC, YYYYmmdd-HHMMSS). */
export function backupFileName(at: Date): string {
  const iso = at.toISOString();
  return `taskboard-${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}.db.gz`;
}

/** Name of the backup written before pending migrations are applied; distinct from daily backups. */
export function preMigrationBackupFileName(at: Date): string {
  const iso = at.toISOString();
  return `taskboard-pre-migration-${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}.db.gz`;
}

/** Whether `name` is a pre-migration backup (never selected by the daily retention clean-up). */
export function isPreMigrationBackupFileName(name: string): boolean {
  return PRE_MIGRATION_BACKUP_NAME_RE.test(name);
}

function preMigrationStatePath(backupsDir: string, backupName: string): string {
  return join(backupsDir, `${backupName}.state`);
}

async function findMatchingPreMigrationBackup(
  backupsDir: string,
  fingerprint: string,
): Promise<string | null> {
  const entries = await readdir(backupsDir, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return [];
    throw err;
  });
  const names = entries
    .filter((entry) => entry.isFile() && isPreMigrationBackupFileName(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse();
  for (const name of names) {
    const state = await readFile(preMigrationStatePath(backupsDir, name), "utf8").catch(() => null);
    if (state?.trim() === fingerprint) return name;
  }
  return null;
}

function isFutureDated(name: string, now: Date): boolean {
  const stamp = backupTimestamp(name);
  return stamp !== null && stamp.getTime() > now.getTime() + FUTURE_TOLERANCE_MS;
}

/**
 * True when there is no usable backup yet, or the newest one is older than the interval (0
 * disables). Future-dated backups are ignored so clock skew never halts new backups.
 */
export function isBackupDue(newest: Date | null, now: Date, intervalHours: number): boolean {
  if (!Number.isFinite(intervalHours) || intervalHours <= 0) return false;
  if (!newest) return true;
  const age = now.getTime() - newest.getTime();
  if (!Number.isFinite(age) || age < 0) return false;
  // Allow a minute of timer jitter so an hourly check at 24h-1s still runs on the 24h mark.
  return age >= intervalHours * HOUR_MS - DUE_SLACK_MS;
}

/**
 * Names of backups older than the newest `keep` real backups, considering only the exact backup
 * name pattern. Future-dated files are never selected for deletion and never count against `keep`.
 */
export function selectBackupsToDelete(names: string[], keep: number, now: Date = new Date()): string[] {
  if (!Number.isFinite(keep) || keep < 1) return [];
  const backups = names.filter((name) => isBackupFileName(name) && !isFutureDated(name, now)).sort();
  return backups.slice(0, Math.max(0, backups.length - Math.floor(keep)));
}

async function listBackupNames(backupsDir: string): Promise<string[]> {
  const entries = await readdir(backupsDir, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return [];
    throw err;
  });
  return entries
    .filter((entry) => entry.isFile() && isBackupFileName(entry.name))
    .map((entry) => entry.name)
    .sort();
}

/** The newest exact-pattern backup file in `backupsDir`, or null when there is none. */
export function newestBackupPath(backupsDir: string): string | null {
  let entries: Dirent[];
  try {
    entries = readdirSync(backupsDir, { withFileTypes: true });
  } catch {
    return null;
  }
  const backups = entries
    .filter((entry) => entry.isFile() && backupTimestamp(entry.name) !== null)
    .map((entry) => entry.name)
    .sort();
  const newest = backups.at(-1);
  return newest ? join(backupsDir, newest) : null;
}

/** Removes temporary files left by an interrupted backup, matching only our own temp pattern. */
export async function cleanupTempBackups(backupsDir: string): Promise<string[]> {
  const entries = await readdir(backupsDir, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return [];
    throw err;
  });
  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !TEMP_NAME_RE.test(entry.name)) continue;
    try {
      await rm(join(backupsDir, entry.name), { force: true });
      removed.push(entry.name);
    } catch (err) {
      console.error(
        `[backup] could not remove leftover temporary file ${entry.name}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
  return removed;
}

async function fsyncDirectory(dir: string): Promise<void> {
  const handle = await open(dir, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

type CreateBackupOptions = { dataDir: string; now?: () => Date };
type BackupKind = "daily" | "pre-migration";

async function createBackup(opts: CreateBackupOptions, kind: BackupKind = "daily"): Promise<string> {
  const dataDir = resolve(opts.dataDir);
  const backupsDir = join(dataDir, "backups");
  const sourcePath = join(dataDir, "taskboard.db");
  const now = opts.now ?? (() => new Date());
  await mkdir(backupsDir, { recursive: true, mode: 0o700 });
  try {
    await chmod(backupsDir, 0o700);
  } catch (err) {
    console.warn(
      `[backup] could not set mode 0700 on ${backupsDir}: ${err instanceof Error ? err.message : err}`,
    );
  }

  const tmpBase = `.taskboard-backup-${process.pid}-${randomBytes(6).toString("hex")}`;
  const tmpDb = join(backupsDir, `${tmpBase}.db`);
  const tmpDbSidecars = [`${tmpDb}-wal`, `${tmpDb}-shm`, `${tmpDb}-journal`];
  const tmpGz = join(backupsDir, `${tmpBase}.gz.tmp`);
  const nameFor = kind === "pre-migration" ? preMigrationBackupFileName : backupFileName;
  // Avoid overwriting a backup made in the same second (e.g. a manual run or skewed clock).
  let stampMs = now().getTime();
  let finalName = nameFor(new Date(stampMs));
  let finalPath = join(backupsDir, finalName);
  while (existsSync(finalPath)) {
    stampMs += 1_000;
    finalName = nameFor(new Date(stampMs));
    finalPath = join(backupsDir, finalName);
  }
  const removeTemps = async () => {
    await Promise.allSettled([tmpDb, ...tmpDbSidecars, tmpGz].map((path) => rm(path, { force: true })));
  };

  try {
    // Pre-create 0600 so the SQLite backup never sits in a world-readable file.
    const raw = await open(tmpDb, "wx", 0o600);
    await raw.close();
    await backupDb(sourcePath, tmpDb);
    await chmod(tmpDb, 0o600);

    const check = checkDbCopyFile(tmpDb);
    if (!check.ok) {
      throw new Error(`backup verification failed: ${check.messages.join("; ")}`);
    }

    // Async streams keep gzip work off the request-handling call stack.
    await pipeline(
      createReadStream(tmpDb),
      createGzip({ level: 9 }),
      createWriteStream(tmpGz, { flags: "wx", mode: 0o600 }),
    );
    await chmod(tmpGz, 0o600);
    const gz = await open(tmpGz, "r+");
    try {
      await gz.sync();
    } finally {
      await gz.close();
    }

    await rename(tmpGz, finalPath);
    await fsyncDirectory(backupsDir);
    await removeTemps();
    return finalName;
  } catch (err) {
    await removeTemps();
    throw err;
  }
}

function formatBytes(bytes: number): string {
  const mib = bytes / (1024 * 1024);
  return `${mib.toFixed(1)} MiB`;
}

export type PreMigrationBackupOptions = {
  dataDir: string;
  now?: () => Date;
};

/**
 * Writes a pre-migration backup through the same verified, fsynced path as daily backups. Checks
 * free space first (the raw copy and gzip temp need about twice the database size) and refuses
 * clearly before creating anything when the disk cannot hold it.
 */
export async function createPreMigrationBackup(opts: PreMigrationBackupOptions): Promise<string> {
  const dataDir = resolve(opts.dataDir);
  const backupsDir = join(dataDir, "backups");
  await mkdir(backupsDir, { recursive: true, mode: 0o700 });
  const fingerprint = databaseStateFingerprint(join(dataDir, "taskboard.db"));
  const existing = await findMatchingPreMigrationBackup(backupsDir, fingerprint);
  if (existing) return existing;
  let sourceBytes = 0;
  for (const file of ["taskboard.db", "taskboard.db-wal", "taskboard.db-journal"]) {
    const full = join(dataDir, file);
    if (existsSync(full)) sourceBytes += statSync(full).size;
  }
  const stats = statfsSync(dataDir);
  const freeBytes = Number(stats.bavail) * Number(stats.bsize);
  const requiredBytes = sourceBytes * 2 + 1024 * 1024;
  if (freeBytes < requiredBytes) {
    throw new Error(
      `not enough free disk space for pre-migration backup in ${dataDir}: need ${formatBytes(requiredBytes)} ` +
        `(database is ${formatBytes(sourceBytes)}, plus copy and gzip), have ${formatBytes(freeBytes)}; ` +
        "free up disk space and restart to run the migration",
    );
  }
  const name = await createBackup(opts, "pre-migration");
  await writeFile(preMigrationStatePath(backupsDir, name), `${fingerprint}\n`, { mode: 0o600 });
  return name;
}

export type PreparePreMigrationBackupOptions = {
  dataDir: string;
  dbPath?: string;
  migrationsFolder?: string;
  now?: () => Date;
};

/**
 * Creates the pre-migration backup only when an existing database actually has pending migrations.
 * Returns the new backup path, or null on a normal start or a new database.
 */
export async function preparePreMigrationBackup(
  opts: PreparePreMigrationBackupOptions,
): Promise<string | null> {
  const dataDir = resolve(opts.dataDir);
  const dbPath = resolve(opts.dbPath ?? join(dataDir, "taskboard.db"));
  if (
    !hasPendingMigrations(dbPath, opts.migrationsFolder ? { migrationsFolder: opts.migrationsFolder } : {})
  ) {
    return null;
  }
  const name = await createPreMigrationBackup({ dataDir, ...(opts.now ? { now: opts.now } : {}) });
  return join(dataDir, "backups", name);
}

/**
 * Removes older pre-migration backups after a newer upgrade succeeded, keeping the backup just
 * made. Daily clean-up ignores these names; this only runs when a new migration succeeds.
 */
export async function pruneOldPreMigrationBackups(
  dataDir: string,
  keepPathOrName: string,
): Promise<string[]> {
  const backupsDir = join(resolve(dataDir), "backups");
  const keepName = basename(keepPathOrName);
  const entries = await readdir(backupsDir, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return [];
    throw err;
  });
  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !isPreMigrationBackupFileName(entry.name) || entry.name === keepName) continue;
    try {
      await rm(join(backupsDir, entry.name), { force: true });
      await rm(preMigrationStatePath(backupsDir, entry.name), { force: true });
      removed.push(entry.name);
    } catch (err) {
      console.error(
        `[backup] could not delete old pre-migration backup ${entry.name}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
  return removed;
}

/** Checks whether a backup is due, creates it, then prunes old exact-pattern backups. */
export async function runBackupCheck(opts: BackupManagerOptions): Promise<BackupCheckOutcome> {
  const now = opts.now ?? (() => new Date());
  const backupsDir = resolve(opts.dataDir, "backups");
  const names = await listBackupNames(backupsDir);
  const futureNames = names.filter((name) => isFutureDated(name, now()));
  if (futureNames.length > 0) {
    console.warn(
      `[backup] ignoring ${futureNames.length} future-dated backup file(s) (clock skew?): ${futureNames.join(", ")}`,
    );
  }
  if (!Number.isFinite(opts.intervalHours) || opts.intervalHours <= 0) {
    return { created: null, removed: [] };
  }
  const newestName = names.findLast((name) => backupTimestamp(name) !== null && !isFutureDated(name, now()));
  const newest = newestName ? backupTimestamp(newestName) : null;
  if (!isBackupDue(newest, now(), opts.intervalHours)) {
    return { created: null, removed: [] };
  }
  const created = await createBackup(opts);

  const current = await listBackupNames(backupsDir);
  const toDelete = selectBackupsToDelete(current, opts.keep, now()).filter((name) => name !== created);
  const removed: string[] = [];
  for (const name of toDelete) {
    try {
      await rm(join(backupsDir, name), { force: true });
      removed.push(name);
    } catch (err) {
      console.error(
        `[backup] could not delete old backup ${name}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
  return { created, removed };
}

/**
 * Cleans leftover temporary backups at start, runs a check shortly after start, then checks hourly.
 * A failed backup is logged and retried at the next check; it never throws out of the timer.
 */
export function startBackupLoop(opts: BackupManagerOptions): () => Promise<void> {
  let stopped = false;
  let running = false;
  let inFlight: Promise<void> | null = null;

  const run = () => {
    if (stopped || running) return;
    running = true;
    inFlight = (async () => {
      try {
        const outcome = await runBackupCheck(opts);
        if (outcome.created) {
          const path = join(resolve(opts.dataDir, "backups"), outcome.created);
          console.log(
            `[backup] wrote ${path}${outcome.removed.length ? ` (removed ${outcome.removed.length} old)` : ""}`,
          );
        }
      } catch (err) {
        console.error(
          `[backup] failed; will retry at the next hourly check: ${err instanceof Error ? err.message : err}`,
        );
      } finally {
        running = false;
        inFlight = null;
      }
    })();
  };

  const backupsDir = resolve(opts.dataDir, "backups");
  void cleanupTempBackups(backupsDir)
    .then((removed) => {
      if (removed.length > 0) {
        console.log(`[backup] removed ${removed.length} leftover temporary backup file(s)`);
      }
    })
    .catch((err) => {
      console.error(
        `[backup] could not clean leftover temporary backups: ${err instanceof Error ? err.message : err}`,
      );
    });

  if (!Number.isFinite(opts.intervalHours) || opts.intervalHours <= 0) {
    return async () => {
      stopped = true;
      await inFlight;
    };
  }

  const initial = setTimeout(() => {
    if (!stopped) run();
  }, INITIAL_BACKUP_DELAY_MS);
  const hourly = setInterval(() => {
    if (!stopped) run();
  }, BACKUP_CHECK_INTERVAL_MS);
  initial.unref();
  hourly.unref();

  return async () => {
    stopped = true;
    clearTimeout(initial);
    clearInterval(hourly);
    await inFlight;
  };
}
