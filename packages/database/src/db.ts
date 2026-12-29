import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type { NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import pg from "pg";
import * as schema from "./schema";

const MIGRATIONS_FOLDER = resolve(dirname(fileURLToPath(import.meta.url)), "..", "drizzle");
const DEFAULT_POOL_MAX = 10;
const DEFAULT_CONNECTION_TIMEOUT_MS = 10_000;
const IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS = 60_000;
const MIGRATION_LOCK_A = 0x6d696772;
const MIGRATION_LOCK_B = 1;

pg.types.setTypeParser(pg.types.builtins.INT8, (value) => Number(value));
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (value) => Number(value));
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

export type OpenDbOptions = {
  /** Directory holding drizzle migrations; defaults to the package's bundled `drizzle/` folder. */
  migrationsFolder?: string;
  max?: number;
  idleTimeoutMillis?: number;
  allowExitOnIdle?: boolean;
  connectionTimeoutMillis?: number;
  onPoolError?: (err: Error) => void;
  /** Skip applying migrations; for callers that know the schema is already current. */
  skipMigrations?: boolean;
};

function resolveMigrationsFolder(opts: OpenDbOptions): string {
  const migrationsFolder = opts.migrationsFolder ?? MIGRATIONS_FOLDER;
  if (migrationsFolder.trim() === "") {
    throw new Error("openDb: migrationsFolder must be a non-empty string");
  }
  return migrationsFolder;
}

function createPool(url: string, opts: OpenDbOptions): pg.Pool {
  const pool = new pg.Pool({
    connectionString: url,
    max: opts.max ?? DEFAULT_POOL_MAX,
    options: "-c TimeZone=UTC",
    application_name: "taskboard",
    connectionTimeoutMillis: opts.connectionTimeoutMillis ?? DEFAULT_CONNECTION_TIMEOUT_MS,
    idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS,
    ...(opts.idleTimeoutMillis !== undefined ? { idleTimeoutMillis: opts.idleTimeoutMillis } : {}),
    ...(opts.allowExitOnIdle !== undefined ? { allowExitOnIdle: opts.allowExitOnIdle } : {}),
  });
  const reported = new WeakSet<object>();
  const report = (err: Error) => {
    if (err && typeof err === "object") {
      if (reported.has(err)) return;
      reported.add(err);
    }
    try {
      opts.onPoolError?.(err);
    } catch {
      // A listener failure must not take the process down.
    }
  };
  pool.on("error", report);
  pool.on("connect", (client) => {
    client.on("error", report);
  });
  return pool;
}

const WORKSPACES_MIGRATION = "0005_workspaces";

/** When a migration was made, which is how the database remembers it; undefined when the folder lacks it. */
function migrationTime(migrationsFolder: string, tag: string): number | undefined {
  const journal = JSON.parse(readFileSync(resolve(migrationsFolder, "meta", "_journal.json"), "utf8")) as {
    entries: { tag: string; when: number }[];
  };
  return journal.entries.find((entry) => entry.tag === tag)?.when;
}

/** Boards made before workspaces cannot be moved into one, so such a database is left exactly as it is. */
async function refuseDataFromBeforeWorkspaces(db: Db): Promise<void> {
  const found = await db.execute<{ used: boolean }>(sql`
    select exists (select 1 from users) or exists (select 1 from boards) or exists (select 1 from settings) as used
  `);
  if (!found.rows[0]?.used) return;
  throw new Error(
    "this database was made by an older version and holds data that this version cannot take over. " +
      "Start this version with a new, empty database, or go back to the version you used before",
  );
}

/** Applies pending migrations in one transaction, including the migration bookkeeping. */
async function applyMigrations(db: Db, migrationsFolder: string): Promise<void> {
  const migrations = readMigrationFiles({ migrationsFolder });
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${MIGRATION_LOCK_A}::int4, ${MIGRATION_LOCK_B}::int4)`);
    await tx.execute(sql`create schema if not exists "drizzle"`);
    await tx.execute(sql`
      create table if not exists "drizzle"."__drizzle_migrations" (
        id serial primary key,
        hash text not null,
        created_at bigint
      )
    `);
    const last = await tx.execute<{ created_at: string | number | null }>(
      sql`select created_at from "drizzle"."__drizzle_migrations" order by created_at desc limit 1`,
    );
    const lastCreatedAt = last.rows[0]?.created_at;
    const lastMillis = lastCreatedAt === null || lastCreatedAt === undefined ? null : Number(lastCreatedAt);
    const pending = migrations.filter(
      (migration) =>
        lastMillis === null || !Number.isFinite(lastMillis) || lastMillis < migration.folderMillis,
    );
    const workspacesAt = migrationTime(migrationsFolder, WORKSPACES_MIGRATION);
    if (lastMillis !== null && pending.some(({ folderMillis }) => folderMillis === workspacesAt)) {
      await refuseDataFromBeforeWorkspaces(tx);
    }
    for (const migration of pending) {
      for (const statement of migration.sql) {
        if (!statement.trim()) continue;
        await tx.execute(sql.raw(statement));
      }
      await tx.execute(
        sql`insert into "drizzle"."__drizzle_migrations" ("hash", "created_at") values (${migration.hash}, ${migration.folderMillis})`,
      );
    }
  });
}

export type Db = PgDatabase<NodePgQueryResultHKT, typeof schema>;

/** Opens a Postgres pool at `url`, applies pending migrations, and returns the Drizzle handle. */
export async function openDb(url: string, opts: OpenDbOptions = {}): Promise<Db> {
  if (typeof url !== "string" || url.trim() === "") {
    throw new Error("openDb: database URL must be a non-empty string");
  }
  const migrationsFolder = resolveMigrationsFolder(opts);
  const pool = createPool(url, opts);
  const db = drizzle(pool, { schema });
  try {
    if (!opts.skipMigrations) await applyMigrations(db, migrationsFolder);
    return db;
  } catch (err) {
    await pool.end().catch(() => {});
    throw err;
  }
}

const closedPools = new WeakSet<pg.Pool>();

function poolOf(db: Db, operation: string): pg.Pool {
  const pool = (db as unknown as { $client?: pg.Pool }).$client;
  if (!pool) throw new Error(`${operation}: handle is not a database pool`);
  return pool;
}

/** How many connections a handle returned by `openDb` can use at once. */
export function maxConnections(db: Db): number {
  return poolOf(db, "maxConnections").options.max;
}

/** Closes the connection pool behind a handle returned by `openDb`. */
export async function closeDb(db: Db): Promise<void> {
  const pool = poolOf(db, "closeDb");
  if (closedPools.has(pool)) return;
  closedPools.add(pool);
  await pool.end();
}

function findInCause<T>(
  err: unknown,
  pick: (value: Record<string, unknown>) => T | undefined,
): T | undefined {
  const seen = new Set<unknown>();
  let current: unknown = err;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const value = pick(current as Record<string, unknown>);
    if (value !== undefined) return value;
    const next = (current as { cause?: unknown }).cause;
    if (next !== undefined) {
      current = next;
      continue;
    }
    const errors = (current as { errors?: unknown }).errors;
    if (Array.isArray(errors) && errors.length > 0) {
      current = errors[0];
      continue;
    }
    break;
  }
  return undefined;
}

/** The Postgres SQLSTATE code, including one wrapped in a driver error's `cause`. */
export function dbErrorCode(err: unknown): string | undefined {
  return findInCause(err, (value) => (typeof value.code === "string" ? value.code : undefined));
}

/** The failing constraint name, including one wrapped in a driver error's `cause`. */
export function dbErrorConstraint(err: unknown): string | undefined {
  return findInCause(err, (value) => (typeof value.constraint === "string" ? value.constraint : undefined));
}

const LOCK_KEY_A = 0x7461736b;
const LOCK_KEY_B = 0x6c6f636b;
const LOCK_SQL = "select pg_try_advisory_lock($1::int4, $2::int4) as locked";
const UNLOCK_SQL = "select pg_advisory_unlock($1::int4, $2::int4)";
const LOCK_HOLDER_SQL = `
  select l.pid, a.application_name as name
  from pg_locks l left join pg_stat_activity a on a.pid = l.pid
  where l.locktype = 'advisory' and l.granted and l.objsubid = 2
    and l.classid = $1::int4 and l.objid = $2::int4
    and l.database = (select oid from pg_database where datname = current_database())`;
const LOCK_RETRY_MS = 100;
const LOCK_CONNECT_TIMEOUT_MS = 2_000;
const LOCK_QUERY_TIMEOUT_MS = 5_000;
const LOCK_CLOSE_TIMEOUT_MS = 1_000;
/** How often the held connection is checked; with the query timeout, a dead one shows within 15 s. */
const LOCK_CHECK_MS = 10_000;
/** Postgres drops a peer that stops answering after 25 s, so never before this server noticed itself. */
const LOCK_SESSION_OPTIONS =
  "-c TimeZone=UTC -c tcp_keepalives_idle=10 -c tcp_keepalives_interval=5 -c tcp_keepalives_count=3";
/** How long to keep trying while it is unclear who holds the lock. */
const LOCK_RECONNECT_GRACE_MS = 30_000;
/** How long another taskboard may be seen holding the lock before it counts as taken over. */
const LOCK_TAKEN_GRACE_MS = 1_000;

export type AcquireServerLockOptions = {
  /** How long to wait for a closing server to release the lock. Defaults to 15 s. */
  timeoutMs?: number;
  /** Called when the connection dropped and another server took the lock before this one could. */
  onLost?: () => void;
  /** Tests shorten the time between two checks of the held connection. */
  checkMs?: number;
  /** Tests shorten the grace while an unknown holder keeps the lock. */
  reconnectGraceMs?: number;
  /** Tests can supply a controlled clock so grace checks do not depend on machine speed. */
  now?: () => number;
};

export type ServerLock = {
  release(): Promise<void>;
};

type LockSession = {
  client: pg.Client;
  /** Calls `cb` when the connection drops, also if that happened before. Returns an unsubscribe. */
  onGone(cb: () => void): () => void;
};

async function closeLockSession(session: LockSession): Promise<void> {
  const { client } = session;
  const closing = client.end().catch(() => {});
  let offGone: (() => void) | undefined;
  const ended = new Promise<void>((resolve) => {
    offGone = session.onGone(resolve);
  });
  // A connection that went silent never confirms the goodbye. The timer is cleared when the close
  // finishes so a finished release leaves no timer behind.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      const stream = (
        client as unknown as {
          connection?: {
            stream?: {
              destroyed?: boolean;
              closed?: boolean;
              readableEnded?: boolean;
              writableEnded?: boolean;
              destroy(): void;
            };
          };
        }
      ).connection?.stream;
      const alreadyEnded = Boolean(
        stream &&
          (stream.destroyed ||
            stream.closed ||
            (stream.readableEnded === true && stream.writableEnded === true)),
      );
      if (stream && !alreadyEnded) stream.destroy();
      resolve();
    }, LOCK_CLOSE_TIMEOUT_MS);
  });
  try {
    await Promise.race([closing, ended, timedOut]);
  } finally {
    if (timer) clearTimeout(timer);
    offGone?.();
  }
}

async function openLockSession(url: string, name: string): Promise<LockSession> {
  const client = new pg.Client({
    connectionString: url,
    options: LOCK_SESSION_OPTIONS,
    application_name: name,
    connectionTimeoutMillis: LOCK_CONNECT_TIMEOUT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    query_timeout: LOCK_QUERY_TIMEOUT_MS,
  });
  let gone = false;
  const goneListeners = new Set<() => void>();
  const markGone = () => {
    if (gone) return;
    gone = true;
    const listeners = [...goneListeners];
    goneListeners.clear();
    for (const listener of listeners) listener();
  };
  client.on("error", markGone);
  client.on("end", markGone);
  const session: LockSession = {
    client,
    onGone(cb) {
      if (gone) {
        queueMicrotask(cb);
        return () => {};
      }
      goneListeners.add(cb);
      return () => {
        goneListeners.delete(cb);
      };
    },
  };
  try {
    await client.connect();
    return session;
  } catch (err) {
    await closeLockSession(session);
    throw err;
  }
}

async function tryLock({ client }: LockSession): Promise<boolean> {
  const result = await client.query<{ locked: boolean }>(LOCK_SQL, [LOCK_KEY_A, LOCK_KEY_B]);
  return result.rows[0]?.locked === true;
}

/**
 * Whether another taskboard holds the lock. A session of this process that Postgres still believes
 * in is ended instead, which frees the lock.
 */
async function heldByAnother({ client }: LockSession, ownName: string): Promise<boolean> {
  const { rows } = await client.query<{ pid: number; name: string | null }>(LOCK_HOLDER_SQL, [
    LOCK_KEY_A,
    LOCK_KEY_B,
  ]);
  const [holder] = rows;
  if (holder?.name !== ownName) return Boolean(holder?.name);
  await client.query("select pg_terminate_backend($1)", [holder.pid]);
  return false;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Takes a session advisory lock on the database for this process. The lock is tied to a dedicated
 * Postgres connection, so a crash or killed process releases it automatically. If that connection
 * drops or goes silent, it reconnects and takes the lock again; if another process took it first,
 * `onLost` runs.
 *
 * Writes go on while the lock is being taken back. Two servers writing at once do no harm to the
 * data, because every write takes its row locks in Postgres. They must not go on for long, though: a
 * newer server may change the tables. This one notices a silent connection before Postgres gives the
 * lock away, and stops about a second after it sees another server holding it.
 */
export async function acquireServerLock(
  url: string,
  opts: AcquireServerLockOptions = {},
): Promise<ServerLock> {
  if (typeof url !== "string" || url.trim() === "") {
    throw new Error("acquireServerLock: database URL must be a non-empty string");
  }
  const name = `taskboard-lock-${randomBytes(6).toString("hex")}`;
  const nowMs = opts.now ?? Date.now;
  const deadline = nowMs() + (opts.timeoutMs ?? 15_000);

  const first = await openLockSession(url, name);
  try {
    while (!(await tryLock(first))) {
      const remaining = deadline - nowMs();
      if (remaining <= 0) {
        throw new Error("another taskboard server is already using this database");
      }
      await delay(Math.min(LOCK_RETRY_MS, remaining));
    }
  } catch (err) {
    await closeLockSession(first);
    throw err;
  }

  let released = false;
  const stoppedWaiters = new Set<() => void>();
  const stop = (): void => {
    for (const wake of [...stoppedWaiters]) wake();
  };
  /** Waits `ms`, or less when the lock is released or the given session drops. */
  const pause = async (ms: number, session?: LockSession): Promise<"stopped" | "gone" | "waited"> => {
    // The release may have come during a query, when nothing was waiting for it.
    if (released) return "stopped";
    let timer: ReturnType<typeof setTimeout> | undefined;
    let offGone: (() => void) | undefined;
    let done = false;
    let settle: (result: "stopped" | "gone" | "waited") => void = () => {};
    const onStop = () => {
      if (done) return;
      done = true;
      settle("stopped");
    };
    try {
      return await new Promise<"stopped" | "gone" | "waited">((resolve) => {
        settle = resolve;
        stoppedWaiters.add(onStop);
        if (session) {
          offGone = session.onGone(() => {
            if (done) return;
            done = true;
            resolve("gone");
          });
        }
        timer = setTimeout(() => {
          if (done) return;
          done = true;
          resolve("waited");
        }, ms);
      });
    } finally {
      if (timer) clearTimeout(timer);
      stoppedWaiters.delete(onStop);
      offGone?.();
    }
  };

  /** Resolves when the session no longer answers, or on release. */
  const untilDropped = async (session: LockSession): Promise<void> => {
    while ((await pause(opts.checkMs ?? LOCK_CHECK_MS, session)) === "waited") {
      try {
        await session.client.query("select 1");
      } catch {
        return;
      }
    }
  };

  /** Takes the lock again on a new connection; null when another server has it, or on release. */
  const takeBack = async (): Promise<LockSession | null> => {
    let session: LockSession | null = null;
    let blockedSince: number | undefined;
    const reconnectGrace = opts.reconnectGraceMs ?? LOCK_RECONNECT_GRACE_MS;
    while (!released) {
      try {
        session ??= await openLockSession(url, name);
        if (await tryLock(session)) return session;
      } catch {
        // Try again with a fresh connection.
        if (session) await closeLockSession(session);
        session = null;
        blockedSince = undefined;
        await pause(LOCK_RETRY_MS);
        continue;
      }
      blockedSince ??= nowMs();
      let taken: boolean | undefined;
      try {
        taken = await heldByAnother(session, name);
      } catch {
        // An error while the connection is still fine leaves the holder unknown: keep blockedSince
        // and wait out the long grace. A connection that really dropped starts over as before.
        let alive = true;
        try {
          await session.client.query("select 1");
        } catch {
          alive = false;
        }
        if (!alive) {
          await closeLockSession(session);
          session = null;
          blockedSince = undefined;
          await pause(LOCK_RETRY_MS);
          continue;
        }
      }
      const grace = taken === true ? LOCK_TAKEN_GRACE_MS : reconnectGrace;
      if (nowMs() - blockedSince >= grace) {
        await closeLockSession(session);
        return null;
      }
      await pause(LOCK_RETRY_MS);
    }
    if (session) await closeLockSession(session);
    return null;
  };

  const keeping = (async () => {
    let session = first;
    for (;;) {
      await untilDropped(session);
      if (released) {
        // Closing the connection would free the lock too, but only once Postgres notices.
        await session.client.query(UNLOCK_SQL, [LOCK_KEY_A, LOCK_KEY_B]).catch(() => {});
        await closeLockSession(session);
        return;
      }
      await closeLockSession(session);
      const next = await takeBack();
      if (next) {
        session = next;
        continue;
      }
      if (!released) {
        try {
          opts.onLost?.();
        } catch {
          // A listener failure must not become an unhandled rejection.
        }
      }
      return;
    }
  })();

  return {
    release(): Promise<void> {
      released = true;
      stop();
      return keeping;
    },
  };
}
