import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { readMigrationFiles } from "drizzle-orm/migrator";
import * as schema from "./schema";

const MIGRATIONS_FOLDER = resolve(dirname(fileURLToPath(import.meta.url)), "..", "drizzle");

export type OpenDbOptions = {
  /** Directory holding drizzle migrations; defaults to the package's bundled `drizzle/` folder. */
  migrationsFolder?: string;
};

function resolveMigrationsFolder(opts: OpenDbOptions): string {
  const migrationsFolder = opts.migrationsFolder ?? MIGRATIONS_FOLDER;
  if (migrationsFolder.trim() === "") {
    throw new Error("openDb: migrationsFolder must be a non-empty string");
  }
  return migrationsFolder;
}

/**
 * Applies pending migrations in one transaction and runs the foreign key check before committing,
 * so a migration that leaves broken links is rolled back instead of partially upgrading the file.
 */
function applyMigrations(sqlite: Database.Database, migrationsFolder: string): void {
  const migrations = readMigrationFiles({ migrationsFolder });
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS "__drizzle_migrations" (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at numeric
    )
  `);
  const last = sqlite
    .prepare('SELECT id, hash, created_at FROM "__drizzle_migrations" ORDER BY created_at DESC LIMIT 1')
    .get() as { created_at: number | string | null } | undefined;
  const lastMillis =
    last?.created_at !== null && last?.created_at !== undefined ? Number(last.created_at) : null;
  const pending = migrations.filter(
    (migration) => lastMillis === null || !Number.isFinite(lastMillis) || lastMillis < migration.folderMillis,
  );
  if (pending.length === 0) return;

  sqlite.exec("BEGIN");
  try {
    for (const migration of pending) {
      for (const statement of migration.sql) {
        if (!statement.trim()) continue;
        sqlite.exec(statement);
      }
      sqlite
        .prepare('INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES (?, ?)')
        .run(migration.hash, migration.folderMillis);
    }
    const violations = sqlite.pragma("foreign_key_check") as unknown[];
    if (Array.isArray(violations) && violations.length > 0) {
      throw new Error(`openDb: foreign_key_check failed (${JSON.stringify(violations.slice(0, 5))})`);
    }
    sqlite.exec("COMMIT");
  } catch (err) {
    try {
      sqlite.exec("ROLLBACK");
    } catch {
      // The transaction may already have been rolled back by SQLite.
    }
    throw err;
  }
}

/**
 * Whether an existing, non-empty database file has migrations from `migrationsFolder` that have
 * not been applied yet. Used to back up before an upgrade; a missing or empty file is a new
 * database and has nothing to back up.
 */
export function hasPendingMigrations(path: string, opts: OpenDbOptions = {}): boolean {
  if (typeof path !== "string" || path.trim() === "") {
    throw new Error("hasPendingMigrations: path must be a non-empty string");
  }
  const migrationsFolder = resolveMigrationsFolder(opts);
  if (!existsSync(path) || statSync(path).size === 0) return false;
  const migrations = readMigrationFiles({ migrationsFolder });
  if (migrations.length === 0) return false;
  const sqlite = new Database(path, { readonly: true, fileMustExist: true });
  try {
    sqlite.pragma("busy_timeout = 5000");
    const migrationTable = sqlite
      .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'")
      .get();
    if (!migrationTable) {
      const userTable = sqlite
        .prepare(
          "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1",
        )
        .get();
      return Boolean(userTable);
    }
    const last = sqlite
      .prepare('SELECT created_at FROM "__drizzle_migrations" ORDER BY created_at DESC LIMIT 1')
      .get() as { created_at: number | string | null } | undefined;
    if (!last || last.created_at === null) return true;
    const lastMillis = Number(last.created_at);
    if (!Number.isFinite(lastMillis)) return true;
    return migrations.some((migration) => lastMillis < migration.folderMillis);
  } finally {
    sqlite.close();
  }
}

/** Opens a SQLite database at `path`, applies pending migrations, and returns the Drizzle handle. */
export function openDb(path: string, opts: OpenDbOptions = {}) {
  if (typeof path !== "string" || path.trim() === "") {
    throw new Error("openDb: path must be a non-empty string");
  }
  const migrationsFolder = resolveMigrationsFolder(opts);
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });

  const sqlite = new Database(path);
  try {
    // Sorting and table rebuilds must not depend on a writable TMPDIR (read-only containers, full /tmp).
    sqlite.pragma("temp_store = MEMORY");
    if (path !== ":memory:") {
      sqlite.pragma("journal_mode = WAL");
      // better-sqlite3 builds SQLite with WAL defaulting to NORMAL, which can lose the last commits on
      // a power cut. FULL makes every committed write durable before it returns.
      sqlite.pragma("synchronous = FULL");
    }
    // Migrations may rebuild a table (DROP TABLE + rename) to change constraints. With foreign keys ON
    // that DROP cascades into child rows, and `PRAGMA foreign_keys` is a no-op inside the migration
    // transaction, so it is disabled before migrating and checked explicitly inside the transaction.
    sqlite.pragma("foreign_keys = OFF");
    sqlite.pragma("busy_timeout = 5000");

    const db = drizzle(sqlite, { schema });
    applyMigrations(sqlite, migrationsFolder);

    sqlite.pragma("foreign_keys = ON");
    const violations = sqlite.pragma("foreign_key_check") as unknown[];
    if (Array.isArray(violations) && violations.length > 0) {
      throw new Error(`openDb: foreign_key_check failed (${JSON.stringify(violations.slice(0, 5))})`);
    }
    return db;
  } catch (err) {
    sqlite.close();
    throw err;
  }
}

export type Db = ReturnType<typeof openDb>;

export type IntegrityCheck = { ok: boolean; messages: string[]; kind?: "corrupt" | "io_error" };

function quickCheck(sqlite: Database.Database): IntegrityCheck {
  const rows = sqlite.pragma("quick_check") as Record<string, unknown>[];
  const messages = rows.map((row) => String(Object.values(row)[0])).filter((value) => value !== "ok");
  if (rows.length === 0) return { ok: false, messages: ["PRAGMA quick_check returned no rows"] };
  return { ok: messages.length === 0, messages };
}

/**
 * Runs `PRAGMA quick_check` on a disposable database copy opened in place. Opening a WAL-mode
 * database creates `-wal`/`-shm` files next to it, so callers must only use this on files they own
 * or created themselves (for example a temporary backup copy), never the live data directory.
 */
export function checkDbCopyFile(path: string): IntegrityCheck {
  let sqlite: Database.Database | undefined;
  try {
    sqlite = new Database(path, { fileMustExist: true });
    sqlite.pragma("temp_store = MEMORY");
    return quickCheck(sqlite);
  } catch (err) {
    return { ok: false, kind: "corrupt", messages: [err instanceof Error ? err.message : String(err)] };
  } finally {
    sqlite?.close();
  }
}

/**
 * Checks an existing database file without modifying anything in its directory: copies the file
 * (and its `-wal` if present) to a private temporary directory and runs `PRAGMA quick_check` there.
 */
const TEMP_IO_CODES = new Set(["EACCES", "EPERM", "EROFS", "ENOENT", "ENOSPC", "ENOTDIR"]);

function isTempIoError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" && TEMP_IO_CODES.has(code);
}

function copyDbForCheck(path: string, root: string): IntegrityCheck {
  let tempDir: string | undefined;
  try {
    tempDir = mkdtempSync(join(root, "taskboard-check-"));
    const copy = join(tempDir, "check.db");
    copyFileSync(path, copy);
    if (existsSync(`${path}-wal`)) copyFileSync(`${path}-wal`, `${copy}-wal`);
    if (existsSync(`${path}-journal`)) copyFileSync(`${path}-journal`, `${copy}-journal`);
    return checkDbCopyFile(copy);
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
}

export type CheckDbFileOptions = {
  /** Fallback directory tested when the system temp directory cannot be written. */
  tempRoot?: string;
};

/**
 * Checks an existing database file without modifying anything in its live directory: copies the
 * file (and its `-wal` if present) to a private temporary directory and runs `PRAGMA quick_check`
 * there. If the system temp directory is unusable (read-only, full, missing), retries inside
 * `tempRoot` (or the database's own directory) and reports an infrastructure error rather than
 * reporting the database is corrupt if no temporary copy can be made.
 */
export function checkDbFile(path: string, opts: CheckDbFileOptions = {}): IntegrityCheck {
  if (!existsSync(path)) {
    return { ok: false, kind: "io_error", messages: [`database not found at ${path}`] };
  }
  const systemRoot = tmpdir();
  const roots: string[] = [systemRoot];
  const fallback = opts.tempRoot ?? dirname(resolve(path));
  if (resolve(fallback) !== resolve(systemRoot)) roots.push(fallback);
  let lastError: unknown;
  for (const root of roots) {
    try {
      return copyDbForCheck(path, root);
    } catch (err) {
      lastError = err;
      if (!isTempIoError(err)) {
        return {
          ok: false,
          kind: "io_error",
          messages: [err instanceof Error ? err.message : String(err)],
        };
      }
    }
  }
  const message = lastError instanceof Error ? lastError.message : String(lastError);
  return {
    ok: false,
    kind: "io_error",
    messages: [`could not check database (temporary directory unusable): ${message}`],
  };
}

export type ServerLock = {
  /** Releases the OS/SQLite lock and closes the lock database. */
  release(): void;
};

/**
 * Takes an exclusive lock on `dataDir` for this process. Uses a dedicated DELETE-journal SQLite
 * database with `BEGIN EXCLUSIVE` held for the process lifetime: the kernel releases the lock
 * automatically on SIGKILL or power loss, so a leftover lock file never blocks a restart.
 */
export function acquireServerLock(dataDir: string): ServerLock {
  const dir = resolve(dataDir);
  const lockPath = join(dir, ".taskboard.lock.db");
  let sqlite: Database.Database;
  try {
    sqlite = new Database(lockPath);
  } catch (err) {
    throw new Error(
      `could not open lock file ${lockPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  try {
    sqlite.pragma("busy_timeout = 0");
    sqlite.pragma("journal_mode = DELETE");
    sqlite.exec("BEGIN EXCLUSIVE");
  } catch (err) {
    sqlite.close();
    throw new Error(
      `another taskboard server is already using data directory ${dir} (lock ${lockPath}: ${
        err instanceof Error ? err.message : String(err)
      })`,
    );
  }
  let released = false;
  return {
    release() {
      if (released) return;
      released = true;
      try {
        sqlite.exec("ROLLBACK");
      } catch {
        // The transaction may already be gone; closing still releases the lock.
      }
      sqlite.close();
    },
  };
}

/** Closes the underlying SQLite connection. */
export function closeDb(db: Db): void {
  db.$client.close();
}

/**
 * Logical database fingerprint: a SHA-256 over SQLite's serialized database, independent of WAL
 * files and file headers, used to recognize that a pre-migration backup already holds this state.
 */
export function databaseStateFingerprint(path: string): string {
  const sqlite = new Database(path, { readonly: true, fileMustExist: true });
  try {
    sqlite.pragma("busy_timeout = 5000");
    const bytes = sqlite.serialize();
    return createHash("sha256").update(bytes).digest("hex");
  } finally {
    sqlite.close();
  }
}

/**
 * Uses SQLite's online backup API to write a consistent copy of `sourcePath` to `destinationPath`
 * (safe while the server is running, including WAL content). The destination directory must exist.
 */
export async function backupDb(sourcePath: string, destinationPath: string): Promise<void> {
  if (!existsSync(sourcePath)) {
    throw new Error(`backupDb: database not found at ${sourcePath}`);
  }
  const sqlite = new Database(sourcePath, { readonly: true, fileMustExist: true });
  try {
    await sqlite.backup(destinationPath);
  } finally {
    sqlite.close();
  }
}
