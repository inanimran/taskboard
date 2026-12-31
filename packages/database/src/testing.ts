import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import pg from "pg";
import { afterAll, onTestFinished } from "vitest";
import { closeDb, type Db, openDb } from "./db";
import { workspaces } from "./schema";

const MIGRATIONS_FOLDER = resolve(dirname(fileURLToPath(import.meta.url)), "..", "drizzle");
const DEFAULT_TEST_DATABASE_URL = "postgres://taskboard:taskboard@127.0.0.1:5440/taskboard";
const NO_DATABASE_MESSAGE =
  "cannot connect to test PostgreSQL; start it with: docker compose -f compose.dev.yaml up -d";
const TEMPLATE_LOCK_A = 0x74626d70;
const TEMPLATE_LOCK_B = 1;

export function testDatabaseUrl(): string {
  return process.env.TEST_DATABASE_URL?.trim() || DEFAULT_TEST_DATABASE_URL;
}

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function databaseUrlFor(name: string): string {
  const url = new URL(testDatabaseUrl());
  url.pathname = `/${name}`;
  return url.toString();
}

function lockKeyFor(name: string): [number, number] {
  const hash = createHash("sha256").update(`taskboard-test:${name}`).digest();
  return [hash.readInt32BE(0), hash.readInt32BE(4)];
}

function unreachable(cause: unknown): Error {
  const error = new Error(NO_DATABASE_MESSAGE);
  (error as { cause?: unknown }).cause = cause;
  return error;
}

let adminPool: pg.Pool | undefined;

function getAdminPool(): pg.Pool {
  if (!adminPool) {
    adminPool = new pg.Pool({
      connectionString: testDatabaseUrl(),
      max: 4,
      idleTimeoutMillis: 50,
      allowExitOnIdle: true,
      connectionTimeoutMillis: 3_000,
      options: "-c TimeZone=UTC",
      application_name: "taskboard-test-admin",
    });
    adminPool.on("error", () => {});
  }
  return adminPool;
}

let leaseClient: pg.Client | undefined;
let leasePromise: Promise<pg.Client> | undefined;

function getLeaseClient(): Promise<pg.Client> {
  if (leaseClient) return Promise.resolve(leaseClient);
  if (!leasePromise) {
    leasePromise = (async () => {
      const client = new pg.Client({
        connectionString: testDatabaseUrl(),
        connectionTimeoutMillis: 3_000,
        options: "-c TimeZone=UTC",
        application_name: "taskboard-test-lease",
      });
      client.on("error", () => {});
      try {
        await client.connect();
      } catch (err) {
        await client.end().catch(() => {});
        throw unreachable(err);
      }
      const connection = client as unknown as {
        connection?: { stream?: { unref?: () => void } };
      };
      connection.connection?.stream?.unref?.();
      leaseClient = client;
      return client;
    })().catch((err) => {
      leasePromise = undefined;
      throw err;
    });
  }
  return leasePromise;
}

async function tryLockWith(client: pg.Client | pg.PoolClient, name: string): Promise<boolean> {
  const [a, b] = lockKeyFor(name);
  const result = await client.query<{ locked: boolean }>(
    "select pg_try_advisory_lock($1::int4, $2::int4) as locked",
    [a, b],
  );
  return result.rows[0]?.locked === true;
}

async function unlockWith(client: pg.Client | pg.PoolClient, name: string): Promise<void> {
  const [a, b] = lockKeyFor(name);
  await client.query("select pg_advisory_unlock($1::int4, $2::int4)", [a, b]).catch(() => {});
}

let leaseQueue: Promise<unknown> = Promise.resolve();

function onLeaseClient<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const next = leaseQueue.then(async () => fn(await getLeaseClient()));
  leaseQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function leaseLock(name: string): Promise<boolean> {
  return onLeaseClient((client) => tryLockWith(client, name));
}

async function releaseLease(name: string): Promise<void> {
  await onLeaseClient((client) => unlockWith(client, name));
}

async function dropDatabase(client: pg.Pool | pg.Client, name: string): Promise<void> {
  await client.query(`drop database if exists ${quoteIdent(name)} with (force)`);
}

type TemplateIdentity = { name: string; buildPrefix: string };

function templateForMigrations(): TemplateIdentity {
  const journal = readFileSync(resolve(MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8");
  const migrations = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER });
  const hash = createHash("sha256").update(journal);
  for (const migration of migrations) {
    hash.update("\0").update(migration.hash).update("\0").update(String(migration.folderMillis));
  }
  const hex = hash.digest("hex").slice(0, 16);
  return { name: `tb_template_${hex}`, buildPrefix: `tb_template_build_${hex}_` };
}

const activeDbs = new Map<string, () => Promise<void>>();
let counter = 0;
let readyPromise: Promise<string> | undefined;

const TEST_DB_NAME = /^tb_test_\d+_\d+_[0-9a-f]{10}$/;

async function sweepLeftovers(client: pg.Client): Promise<void> {
  const result = await client.query<{ datname: string }>(
    "select datname from pg_database where starts_with(datname, 'tb_test_')",
  );
  for (const { datname } of result.rows) {
    if (!TEST_DB_NAME.test(datname)) continue;
    if (activeDbs.has(datname)) continue;
    if (!(await tryLockWith(client, datname))) continue;
    await unlockWith(client, datname);
    if (activeDbs.has(datname)) continue;
    try {
      await dropDatabase(client, datname);
    } catch {
      // Leave a database that cannot be dropped for the next run.
    }
  }
}

async function sweepStaleBuilds(client: pg.Client, buildPrefix: string): Promise<void> {
  const result = await client.query<{ datname: string }>(
    "select datname from pg_database where starts_with(datname, $1)",
    [buildPrefix],
  );
  for (const { datname } of result.rows) {
    await dropDatabase(client, datname).catch(() => {});
  }
}

async function ensureReady(): Promise<string> {
  const pool = getAdminPool();
  let client: pg.PoolClient;
  try {
    client = await pool.connect();
  } catch (err) {
    throw unreachable(err);
  }
  try {
    try {
      await client.query("select 1");
    } catch (err) {
      throw unreachable(err);
    }
    const template = templateForMigrations();
    await client.query("select pg_advisory_lock($1::int4, $2::int4)", [TEMPLATE_LOCK_A, TEMPLATE_LOCK_B]);
    try {
      const existing = await client.query("select 1 from pg_database where datname = $1", [template.name]);
      if (existing.rows.length === 0) {
        await sweepStaleBuilds(client, template.buildPrefix);
        const buildName = `${template.buildPrefix}${process.pid}_${randomBytes(4).toString("hex")}`;
        try {
          await client.query(`create database ${quoteIdent(buildName)}`);
          const db = await openDb(databaseUrlFor(buildName), {
            max: 2,
            idleTimeoutMillis: 50,
            allowExitOnIdle: true,
          });
          await closeDb(db);
          await client.query(
            `alter database ${quoteIdent(buildName)} rename to ${quoteIdent(template.name)}`,
          );
        } catch (err) {
          await dropDatabase(client, buildName).catch(() => {});
          throw err;
        }
      }
      await sweepLeftovers(client);
    } finally {
      await client
        .query("select pg_advisory_unlock($1::int4, $2::int4)", [TEMPLATE_LOCK_A, TEMPLATE_LOCK_B])
        .catch(() => {});
    }
    await getLeaseClient();
    return template.name;
  } finally {
    client.release();
  }
}

function ready(): Promise<string> {
  if (!readyPromise) {
    readyPromise = ensureReady().catch((err) => {
      readyPromise = undefined;
      throw err;
    });
  }
  return readyPromise;
}

export type TestDb = {
  db: Db;
  url: string;
  /** Closes the pool and drops this test's database. Safe to call more than once. */
  cleanup(): Promise<void>;
};

/** Creates a fresh, migrated database cloned from the shared template for one test. */
export async function createTestDb(): Promise<TestDb> {
  const templateName = await ready();
  const pool = getAdminPool();
  let name = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = `tb_test_${process.pid}_${++counter}_${randomBytes(5).toString("hex")}`;
    if (!(await leaseLock(candidate))) continue;
    name = candidate;
    break;
  }
  if (!name) throw new Error("could not reserve a test database name");

  let created = false;
  try {
    await pool.query(`create database ${quoteIdent(name)} template ${quoteIdent(templateName)}`);
    created = true;
    const url = databaseUrlFor(name);
    const db = await openDb(url, {
      // Like a real server. With fewer, core lets one write run at a time and no test ever sees a race.
      max: 10,
      idleTimeoutMillis: 50,
      allowExitOnIdle: true,
      connectionTimeoutMillis: 3_000,
      skipMigrations: true,
    });
    await db.execute(sql`select 1`);
    let cleanupPromise: Promise<void> | undefined;
    const cleanup = (): Promise<void> => {
      if (!cleanupPromise) {
        cleanupPromise = (async () => {
          try {
            await closeDb(db);
          } finally {
            try {
              await dropDatabase(pool, name);
            } finally {
              await releaseLease(name);
              activeDbs.delete(name);
            }
          }
        })();
      }
      return cleanupPromise;
    };
    activeDbs.set(name, cleanup);
    installExitHook();
    return { db, url, cleanup };
  } catch (err) {
    if (created) await dropDatabase(pool, name).catch(() => {});
    await releaseLease(name);
    throw err;
  }
}

const fallbackCleanups = new Set<() => Promise<void>>();

async function drainFallbackCleanups(): Promise<void> {
  const cleanups = [...fallbackCleanups];
  fallbackCleanups.clear();
  for (const cleanup of cleanups) await cleanup().catch(() => {});
}

try {
  afterAll(async () => {
    await drainFallbackCleanups();
  });
} catch {
  // Outside Vitest, process cleanup still drops active databases.
}

function registerTestCleanup(cleanup: () => Promise<void>): void {
  try {
    onTestFinished(cleanup);
    return;
  } catch {
    // Hooks such as beforeAll do not have a current test; clean at the end of the file.
  }
  fallbackCleanups.add(cleanup);
}

/** Creates a fresh test database and registers cleanup when the current test finishes. */
export async function useTestDb(): Promise<TestDb> {
  const testDb = await createTestDb();
  registerTestCleanup(testDb.cleanup);
  return testDb;
}

let exitHookInstalled = false;
let exiting = false;

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on("beforeExit", () => {
    if (exiting) return;
    exiting = true;
    void (async () => {
      for (const cleanup of [...activeDbs.values()]) {
        await cleanup().catch(() => {});
      }
      const lease = leaseClient;
      leaseClient = undefined;
      leasePromise = undefined;
      if (lease) {
        lease.removeAllListeners("error");
        lease.on("error", () => {});
        await lease.end().catch(() => {});
      }
      const pool = adminPool;
      adminPool = undefined;
      if (pool) await pool.end().catch(() => {});
      exiting = false;
    })();
  });
}

export const TEST_WORKSPACE = { id: "test-workspace", slug: "workspace" };

/** A workspace like the one setup makes together with the first account, for tests that skip setup. */
export async function ensureTestWorkspace(
  db: Db,
  { id, slug }: { id: string; slug: string } = TEST_WORKSPACE,
): Promise<void> {
  await db.insert(workspaces).values({ id, slug, name: "Workspace" }).onConflictDoNothing();
}
