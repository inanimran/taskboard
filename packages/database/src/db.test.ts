import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { acquireServerLock, closeDb, dbErrorCode, dbErrorConstraint, openDb } from "./db";
import * as schema from "./schema";
import { createTestDb, ensureTestWorkspace, TEST_WORKSPACE, testDatabaseUrl, useTestDb } from "./testing";

const workspaceId = TEST_WORKSPACE.id;

let freshCounter = 0;

async function createFreshDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const name = `tb_test_fresh_${process.pid}_${++freshCounter}_${Date.now()}`;
  const admin = new pg.Client({
    connectionString: testDatabaseUrl(),
    options: "-c TimeZone=UTC",
  });
  await admin.connect();
  await admin.query(`create database "${name}"`);
  const url = new URL(testDatabaseUrl());
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    async drop() {
      await admin.query(`drop database if exists "${name}" with (force)`).catch(() => {});
      await admin.end().catch(() => {});
    },
  };
}

async function withTestDb<T>(fn: (url: string, db: Awaited<ReturnType<typeof openDb>>) => Promise<T>) {
  const testDb = await createTestDb();
  try {
    return await fn(testDb.url, testDb.db);
  } finally {
    await testDb.cleanup();
  }
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("expected the query to fail");
}

function writeMigrationFolder(folder: string, tag: string, migrationSql: string): void {
  mkdirSync(join(folder, "meta"), { recursive: true });
  writeFileSync(join(folder, `${tag}.sql`), migrationSql);
  writeFileSync(
    join(folder, "meta", "_journal.json"),
    JSON.stringify({
      version: "7",
      dialect: "postgresql",
      entries: [{ idx: 0, version: "7", when: Date.now(), tag, breakpoints: true }],
    }),
  );
}

describe("openDb", () => {
  it("migrates a fresh database", async () => {
    const fresh = await createFreshDatabase();
    try {
      const db = await openDb(fresh.url);
      try {
        const tables = await db.execute<{ n: number }>(
          sql`select count(*)::int as n from information_schema.tables where table_schema = 'public'`,
        );
        expect(tables.rows[0]?.n).toBe(24);
        const migrations = await db.execute<{ n: number }>(
          sql`select count(*)::int as n from drizzle.__drizzle_migrations`,
        );
        expect(migrations.rows[0]?.n).toBe(6);
        expect(await db.select().from(schema.boards)).toEqual([]);
      } finally {
        await closeDb(db);
      }
    } finally {
      await fresh.drop();
    }
  });

  it("reopening a database does not apply migrations twice", async () => {
    const fresh = await createFreshDatabase();
    try {
      const first = await openDb(fresh.url);
      await ensureTestWorkspace(first);
      await first.insert(schema.boards).values({ workspaceId, id: "b1", name: "Work", key: "WRK" });
      const before = await first.execute<{ n: number }>(
        sql`select count(*)::int as n from drizzle.__drizzle_migrations`,
      );
      await closeDb(first);

      const second = await openDb(fresh.url);
      try {
        expect(await second.select().from(schema.boards)).toHaveLength(1);
        const after = await second.execute<{ n: number }>(
          sql`select count(*)::int as n from drizzle.__drizzle_migrations`,
        );
        expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
      } finally {
        await closeDb(second);
      }
    } finally {
      await fresh.drop();
    }
  });

  it("lets four callers open the same empty database together", async () => {
    const fresh = await createFreshDatabase();
    const dbs: Awaited<ReturnType<typeof openDb>>[] = [];
    try {
      const results = await Promise.allSettled([
        openDb(fresh.url),
        openDb(fresh.url),
        openDb(fresh.url),
        openDb(fresh.url),
      ]);
      for (const result of results) {
        if (result.status === "fulfilled") dbs.push(result.value);
      }
      expect(results.map((result) => result.status)).toEqual([
        "fulfilled",
        "fulfilled",
        "fulfilled",
        "fulfilled",
      ]);
      const first = dbs[0];
      if (!first) throw new Error("missing database handle");
      const migrations = await first.execute<{ n: number }>(
        sql`select count(*)::int as n from drizzle.__drizzle_migrations`,
      );
      expect(migrations.rows[0]?.n).toBe(6);
      expect(await first.select().from(schema.boards)).toEqual([]);
    } finally {
      await Promise.all(dbs.map((db) => closeDb(db)));
      await fresh.drop();
    }
  });

  it("rolls back the whole migration when a statement fails", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "taskboard-migrate-"));
    const fresh = await createFreshDatabase();
    try {
      writeMigrationFolder(
        tempDir,
        "9999_fail",
        "create table good (id text);\n--> statement-breakpoint\ncreate table bad (;",
      );
      const err = await caught(openDb(fresh.url, { migrationsFolder: tempDir }));
      expect(err).toBeInstanceOf(Error);

      const client = new pg.Client({ connectionString: fresh.url, options: "-c TimeZone=UTC" });
      await client.connect();
      try {
        const result = await client.query<{ tables: number; migrations: string | null }>(
          `select
             (select count(*)::int from information_schema.tables where table_schema = 'public') as tables,
             to_regclass('drizzle.__drizzle_migrations')::text as migrations`,
        );
        expect(result.rows[0]?.tables).toBe(0);
        expect(result.rows[0]?.migrations).toBeNull();
      } finally {
        await client.end();
      }
    } finally {
      await fresh.drop();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("enforces foreign keys, checks and the due date rule", async () => {
    await withTestDb(async (_url, db) => {
      await ensureTestWorkspace(db);
      await db.insert(schema.boards).values({ workspaceId, id: "b1", name: "Work", key: "WRK" });

      const fkError = await caught(
        db
          .insert(schema.boardStages)
          .values({ workspaceId, id: "s-bad", boardId: "missing", name: "Backlog" }),
      );
      expect(dbErrorCode(fkError)).toBe("23503");
      expect(dbErrorConstraint(fkError)).toBe("board_stages_board_fk");

      await db.insert(schema.boardStages).values({ workspaceId, id: "s1", boardId: "b1", name: "Backlog" });
      expect(await db.select().from(schema.boardStages)).toHaveLength(1);

      const statusError = await caught(
        db.insert(schema.tasks).values({
          workspaceId,
          id: "t-bad-status",
          boardId: "b1",
          number: 1,
          title: "Bad",
          status: "nope",
        }),
      );
      expect(dbErrorCode(statusError)).toBe("23514");
      expect(dbErrorConstraint(statusError)).toBe("tasks_status_check");

      const priorityError = await caught(
        db.insert(schema.tasks).values({
          workspaceId,
          id: "t-bad-priority",
          boardId: "b1",
          number: 2,
          title: "Bad",
          priority: "urgent",
        }),
      );
      expect(dbErrorCode(priorityError)).toBe("23514");
      expect(dbErrorConstraint(priorityError)).toBe("tasks_priority_check");

      const dueError = await caught(
        db.insert(schema.tasks).values({
          workspaceId,
          id: "t-bad-due",
          boardId: "b1",
          number: 3,
          title: "Both",
          dueDate: "2026-12-27",
          dueAt: "2026-12-27T16:00:00.000Z",
        }),
      );
      expect(dbErrorCode(dueError)).toBe("23514");
      expect(dbErrorConstraint(dueError)).toBe("tasks_due_check");

      await db.insert(schema.tasks).values({
        workspaceId,
        id: "t-date",
        boardId: "b1",
        number: 4,
        title: "All day",
        dueDate: "2026-12-27",
      });
      await db.insert(schema.tasks).values({
        workspaceId,
        id: "t-time",
        boardId: "b1",
        number: 5,
        title: "Timed",
        dueAt: "2026-12-27T16:00:00.000Z",
      });
      const rows = await db.select().from(schema.tasks).where(eq(schema.tasks.boardId, "b1"));
      const byId = new Map(rows.map((row) => [row.id, row]));
      expect(byId.get("t-date")?.dueDate).toBe("2026-12-27");
      const indexes = await db.execute<{ indexname: string; indexdef: string }>(
        sql`select indexname, indexdef from pg_indexes where schemaname = 'public'`,
      );
      const defOf = (name: string) => indexes.rows.find((row) => row.indexname === name)?.indexdef;
      const agentIndex = defOf("task_activity_agent_idx");
      expect(agentIndex).toMatch(/left"?\(actor, 6\)/);
      expect(agentIndex).not.toContain("substr");
      expect(agentIndex).toContain("(workspace_id, seq, task_id)");
      expect(defOf("task_activity_at_idx")).toContain("(workspace_id, at, seq)");
      expect(defOf("task_activity_task_idx")).toContain("(workspace_id, task_id, at, seq)");
      expect(defOf("task_activity_board_idx")).toContain("(workspace_id, board_id, at, seq)");
      const remindIndex = defOf("tasks_remind_idx") ?? "";
      expect(remindIndex).toContain("status");
      expect(remindIndex).toContain("deleted_at");
      const unconfirmedIndex = defOf("tasks_unconfirmed_reminder_idx") ?? "";
      expect(unconfirmedIndex).toContain("status");
      expect(unconfirmedIndex).toContain("deleted_at");
      expect(byId.get("t-date")?.dueAt).toBeNull();
      expect(byId.get("t-time")?.dueDate).toBeNull();
      expect(byId.get("t-time")?.dueAt).toBe("2026-12-27T16:00:00.000Z");
    });
  });

  it("enforces the account, link and token schema constraints and indexes", async () => {
    await withTestDb(async (_url, db) => {
      await db.insert(schema.users).values({
        id: "u1",
        username: "owner",
        email: "owner@example.com",
        passwordHash: "unused",
        role: "owner",
      });
      const duplicateOwner = await caught(
        db.insert(schema.users).values({
          id: "u2",
          username: "second",
          email: "second@example.com",
          passwordHash: "unused",
          role: "owner",
        }),
      );
      expect(dbErrorCode(duplicateOwner)).toBe("23505");
      expect(dbErrorConstraint(duplicateOwner)).toBe("users_owner_unique");

      const badRole = await caught(
        db.insert(schema.users).values({
          id: "u3",
          username: "bad",
          email: "bad@example.com",
          passwordHash: "unused",
          role: "superadmin" as never,
        }),
      );
      expect(dbErrorCode(badRole)).toBe("23514");
      expect(dbErrorConstraint(badRole)).toBe("users_role_check");

      const dates = { createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2026-01-08T00:00:00.000Z" };
      const usedAt = "2026-01-02T00:00:00.000Z";
      const reset = { id: "r1", tokenHash: "reset", userId: "u1", createdByUserId: "u1", ...dates };
      await db.insert(schema.passwordResetLinks).values(reset);
      const usedAndRevoked = await caught(
        db
          .insert(schema.passwordResetLinks)
          .values({ ...reset, id: "r2", tokenHash: "reset2", usedAt, revokedAt: usedAt }),
      );
      expect(dbErrorConstraint(usedAndRevoked)).toBe("password_reset_links_used_or_revoked_check");

      await ensureTestWorkspace(db);
      const role = "member" as const;
      const invite = { workspaceId, id: "i1", tokenHash: "invite", role, createdByUserId: "u1", ...dates };
      await db.insert(schema.workspaceInvites).values(invite);
      for (const [id, patch, constraint] of [
        ["role", { role: "owner" as const }, "workspace_invites_role_check"],
        ["nobody", { usedAt }, "workspace_invites_used_by_check"],
        [
          "revoked",
          { usedAt, usedByUserId: "u1", revokedAt: usedAt },
          "workspace_invites_used_or_revoked_check",
        ],
      ] as const) {
        const err = await caught(
          db.insert(schema.workspaceInvites).values({ ...invite, id, tokenHash: id, ...patch }),
        );
        expect(dbErrorConstraint(err), id).toBe(constraint);
      }
      const indexes = await db.execute<{ indexname: string; indexdef: string }>(
        sql`select indexname, indexdef from pg_indexes where schemaname = 'public'`,
      );
      const defOf = (name: string) => indexes.rows.find((row) => row.indexname === name)?.indexdef ?? "";
      for (const [name, columns] of [
        ["password_reset_links_created_by_open_idx", "(created_by_user_id)"],
        ["password_reset_links_user_open_idx", "(user_id)"],
        ["workspace_invites_created_by_open_idx", "(workspace_id, created_by_user_id)"],
      ] as const) {
        expect(defOf(name)).toContain(columns);
        expect(defOf(name)).toMatch(/WHERE.*used_at IS NULL.*revoked_at IS NULL/i);
      }
      expect(defOf("api_tokens_user_idx")).toContain("(workspace_id, user_id, created_at DESC)");
    });
  });

  it("stores timestamps as ISO strings with milliseconds", async () => {
    await withTestDb(async (_url, db) => {
      const fixed = "2026-12-27T16:00:00.123Z";
      await ensureTestWorkspace(db);
      await db
        .insert(schema.boards)
        .values({ workspaceId, id: "b1", name: "Work", key: "WRK", createdAt: fixed, updatedAt: fixed });
      const board = (await db.select().from(schema.boards).where(eq(schema.boards.id, "b1")))[0];
      expect(board?.createdAt).toBe(fixed);
      expect(board?.updatedAt).toBe(fixed);

      const inserted = await db
        .insert(schema.tasks)
        .values({
          workspaceId,
          id: "t1",
          boardId: "b1",
          number: 1,
          title: "Timed",
          dueAt: fixed,
          completedAt: fixed,
        })
        .returning();
      const task = inserted[0];
      expect(task?.dueAt).toBe(fixed);
      expect(task?.completedAt).toBe(fixed);
      expect(task?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(new Date(task?.createdAt ?? "").toISOString()).toBe(task?.createdAt);

      const comment = await db
        .insert(schema.taskComments)
        .values({ workspaceId, id: "c1", taskId: "t1", body: "Hello", createdAt: fixed })
        .returning();
      expect(comment[0]?.createdAt).toBe(fixed);
      expect(typeof comment[0]?.seq).toBe("number");

      const early = "0001-01-01T00:00:00.123Z";
      const oldBoard = await db
        .insert(schema.boards)
        .values({ workspaceId, id: "b-old", name: "Old", key: "OLD", createdAt: early })
        .returning();
      expect(oldBoard[0]?.createdAt).toBe(early);
    });
  });

  it("rejects invalid timestamp strings", async () => {
    await withTestDb(async (_url, db) => {
      await ensureTestWorkspace(db);
      await db.insert(schema.boards).values({ workspaceId, id: "b1", name: "Work", key: "WRK" });
      for (const bad of [
        "infinity",
        "-infinity",
        "now",
        "2026-12-27",
        "2026-12-27T16:00:00.000",
        "2026-02-30T00:00:00.000Z",
        "2026-12-27T16:00:00.000+25:00",
      ]) {
        const err = await caught(
          Promise.resolve().then(() =>
            db
              .insert(schema.tasks)
              .values({ workspaceId, id: `bad-${bad}`, boardId: "b1", number: 1, title: "Bad", dueAt: bad }),
          ),
        );
        expect(String(err)).toMatch(/Invalid timestamp/);
      }
      expect(await db.select().from(schema.tasks)).toEqual([]);
    });
  });

  it("returns count and sum as numbers", async () => {
    await withTestDb(async (_url, db) => {
      await ensureTestWorkspace(db);
      await db.insert(schema.boards).values({ workspaceId, id: "b1", name: "Work", key: "WRK" });
      const count = await db.execute<{ n: number }>(sql`select count(*) as n from boards`);
      expect(count.rows[0]?.n).toBe(1);
      expect(typeof count.rows[0]?.n).toBe("number");

      const sum = await db.execute<{ s: number }>(sql`select sum(next_task_number) as s from boards`);
      expect(sum.rows[0]?.s).toBe(1);
      expect(typeof sum.rows[0]?.s).toBe("number");

      const numeric = await db.execute<{ s: number }>(sql`select sum(1.5::numeric) as s`);
      expect(numeric.rows[0]?.s).toBe(1.5);
      expect(typeof numeric.rows[0]?.s).toBe("number");
    });
  });

  it("survives a backend termination in a transaction and reports the drop once", async () => {
    const testDb = await createTestDb();
    const errors: Error[] = [];
    const db = await openDb(testDb.url, {
      skipMigrations: true,
      max: 2,
      onPoolError: (err) => errors.push(err),
    });
    const watch = new pg.Client({ connectionString: testDb.url, options: "-c TimeZone=UTC" });
    await watch.connect();
    try {
      const failing = db.transaction(async (tx) => {
        const result = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
        const pid = result.rows[0]?.pid;
        if (typeof pid !== "number") throw new Error("missing backend pid");
        await watch.query("select pg_terminate_backend($1)", [pid]);
        await tx.execute(sql`select 1`);
      });
      await expect(failing).rejects.toThrow();
      const deadline = Date.now() + 2_000;
      while (errors.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(errors).toHaveLength(1);
      const after = await db.execute<{ n: number }>(sql`select count(*)::int as n from boards`);
      expect(after.rows[0]?.n).toBe(0);
    } finally {
      await watch.end().catch(() => {});
      await closeDb(db).catch(() => {});
      await testDb.cleanup();
    }
  });
});

async function applyInitMigrationOnly(url: string): Promise<void> {
  const realDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "drizzle");
  const journal = JSON.parse(readFileSync(join(realDir, "meta", "_journal.json"), "utf8")) as {
    version: string;
    dialect: string;
    entries: Array<Record<string, unknown>>;
  };
  const first = journal.entries[0];
  if (!first) throw new Error("missing initial migration entry");
  const tempDir = mkdtempSync(join(tmpdir(), "taskboard-init-"));
  try {
    mkdirSync(join(tempDir, "meta"), { recursive: true });
    writeFileSync(join(tempDir, "0000_init.sql"), readFileSync(join(realDir, "0000_init.sql"), "utf8"));
    writeFileSync(join(tempDir, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: [first] }));
    const db = await openDb(url, { migrationsFolder: tempDir });
    await closeDb(db);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function copyMigrationsThrough(tag: string): { dir: string; cleanup: () => void } {
  const realDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "drizzle");
  const journal = JSON.parse(readFileSync(join(realDir, "meta", "_journal.json"), "utf8")) as {
    version: string;
    dialect: string;
    entries: Array<Record<string, unknown>>;
  };
  const end = journal.entries.findIndex((entry) => entry.tag === tag);
  if (end === -1) throw new Error(`missing migration ${tag}`);
  const entries = journal.entries.slice(0, end + 1);
  const tempDir = mkdtempSync(join(tmpdir(), "taskboard-migrations-"));
  mkdirSync(join(tempDir, "meta"), { recursive: true });
  for (const entry of entries) {
    const name = `${String(entry.tag)}.sql`;
    writeFileSync(join(tempDir, name), readFileSync(join(realDir, name), "utf8"));
  }
  writeFileSync(join(tempDir, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
  return {
    dir: tempDir,
    cleanup: () => rmSync(tempDir, { recursive: true, force: true }),
  };
}

describe("0001 user ids migration", () => {
  it("backfills existing 0.1.0 rows from the account and leaves system rows without an id", async () => {
    const fresh = await createFreshDatabase();
    try {
      await applyInitMigrationOnly(fresh.url);
      const client = new pg.Client({ connectionString: fresh.url, options: "-c TimeZone=UTC" });
      await client.connect();
      try {
        await client.query(`
          insert into users (id, username, password_hash, created_at)
          values ('u1', 'inan', 'hash', '2026-01-01T00:00:00.000Z');
          insert into boards (id, name, key, deleted_by) values ('b1', 'Work', 'WRK', 'token:Claude');
          insert into board_stages (id, board_id, name, deleted_by) values ('s1', 'b1', 'Todo', 'inan'), ('s2', 'b1', 'Done', 'system');
          insert into tasks (id, number, board_id, title, created_by, deleted_by)
            values ('t1', 1, 'b1', 'One', 'token:Claude', 'inan'),
                   ('t2', 2, 'b1', 'Two', 'system', 'system');
          insert into task_comments (id, task_id, body, author_label, deleted_by)
            values ('c1', 't1', 'Agent', 'token:Claude', 'inan'),
                   ('c2', 't1', 'System', null, 'system');
          insert into api_tokens (id, name, token_hash, prefix, revoked_at)
            values ('k1', 'agent', 'hash1', 'p1', null),
                   ('k2', 'old', 'hash2', 'p2', '2026-01-02T00:00:00.000Z');
          insert into task_activity (id, action, actor)
            values ('a1', 'task.created', 'inan'), ('a2', 'task.created', 'token:Claude'),
                   ('a3', 'task.reminded', 'system'), ('a4', 'task.updated', null);
          insert into task_batches (id, actor, ops)
            values ('bt1', 'token:Claude', '[]'::jsonb), ('bt2', 'system', '[]'::jsonb);
          insert into task_mentions (id, source_task_id, target_task_id, text, actor)
            values ('m1', 't1', 't2', 'WRK-2', 'inan'), ('m2', 't2', 't1', 'WRK-1', 'system');
        `);
      } finally {
        await client.end();
      }

      const through0001 = copyMigrationsThrough("0001_user_ids");
      const db = await openDb(fresh.url, { migrationsFolder: through0001.dir });
      try {
        const tokens = await db.execute<{ id: string; user_id: string | null }>(
          sql`select id, user_id from api_tokens order by id`,
        );
        expect(tokens.rows).toEqual([
          { id: "k1", user_id: "u1" },
          { id: "k2", user_id: "u1" },
        ]);
        const comments = await db.execute<{
          id: string;
          author_user_id: string | null;
          deleted_by_user_id: string | null;
        }>(sql`select id, author_user_id, deleted_by_user_id from task_comments order by id`);
        expect(comments.rows).toEqual([
          { id: "c1", author_user_id: "u1", deleted_by_user_id: "u1" },
          { id: "c2", author_user_id: "u1", deleted_by_user_id: null },
        ]);
        const activity = await db.execute<{ id: string; user_id: string | null }>(
          sql`select id, user_id from task_activity order by id`,
        );
        expect(activity.rows).toEqual([
          { id: "a1", user_id: "u1" },
          { id: "a2", user_id: "u1" },
          { id: "a3", user_id: null },
          { id: "a4", user_id: null },
        ]);
        const batches = await db.execute<{ id: string; user_id: string | null }>(
          sql`select id, user_id from task_batches order by id`,
        );
        expect(batches.rows).toEqual([
          { id: "bt1", user_id: "u1" },
          { id: "bt2", user_id: null },
        ]);
        const mentions = await db.execute<{ id: string; user_id: string | null }>(
          sql`select id, user_id from task_mentions order by id`,
        );
        expect(mentions.rows).toEqual([
          { id: "m1", user_id: "u1" },
          { id: "m2", user_id: null },
        ]);
        const tasks = await db.execute<{
          id: string;
          created_by_user_id: string | null;
          deleted_by_user_id: string | null;
        }>(sql`select id, created_by_user_id, deleted_by_user_id from tasks order by id`);
        expect(tasks.rows).toEqual([
          { id: "t1", created_by_user_id: "u1", deleted_by_user_id: "u1" },
          { id: "t2", created_by_user_id: null, deleted_by_user_id: null },
        ]);
        const boards = await db.execute<{ deleted_by_user_id: string | null }>(
          sql`select deleted_by_user_id from boards where id = 'b1'`,
        );
        expect(boards.rows).toEqual([{ deleted_by_user_id: "u1" }]);
        const stages = await db.execute<{ id: string; deleted_by_user_id: string | null }>(
          sql`select id, deleted_by_user_id from board_stages order by id`,
        );
        expect(stages.rows).toEqual([
          { id: "s1", deleted_by_user_id: "u1" },
          { id: "s2", deleted_by_user_id: null },
        ]);
        const columns = await db.execute<{ column_name: string; is_nullable: string }>(sql`
          select column_name, is_nullable from information_schema.columns
          where table_schema = 'public' and table_name = 'api_tokens' and column_name = 'user_id'
        `);
        expect(columns.rows).toEqual([{ column_name: "user_id", is_nullable: "NO" }]);
        const index = await db.execute<{ indexdef: string }>(sql`
          select indexdef from pg_indexes
          where schemaname = 'public' and indexname = 'api_tokens_active_name_unique'
        `);
        expect(index.rows[0]?.indexdef).toContain("(user_id, name)");
      } finally {
        await closeDb(db);
        through0001.cleanup();
      }
    } finally {
      await fresh.drop();
    }
  });

  it("applies cleanly to an empty 0.1.0 database with no account", async () => {
    const fresh = await createFreshDatabase();
    try {
      await applyInitMigrationOnly(fresh.url);
      const db = await openDb(fresh.url);
      try {
        const users = await db.execute<{ n: number }>(sql`select count(*)::int as n from users`);
        expect(users.rows[0]?.n).toBe(0);
        const columns = await db.execute<{ column_name: string; is_nullable: string }>(sql`
          select column_name, is_nullable from information_schema.columns
          where table_schema = 'public' and table_name = 'api_tokens' and column_name = 'user_id'
        `);
        expect(columns.rows).toEqual([{ column_name: "user_id", is_nullable: "NO" }]);
        const nullable = await db.execute<{ n: number }>(sql`
          select count(*)::int as n from information_schema.columns
          where table_schema = 'public' and column_name in
            ('author_user_id', 'created_by_user_id', 'deleted_by_user_id', 'user_id')
            and table_name <> 'api_tokens' and is_nullable = 'YES'
        `);
        expect(nullable.rows[0]?.n).toBeGreaterThan(0);
      } finally {
        await closeDb(db);
      }
    } finally {
      await fresh.drop();
    }
  });
});

describe("0005 workspaces migration", () => {
  /** Tables, columns, constraints, indexes, applied migrations and account rows: what must not change. */
  async function contentsOf(url: string) {
    const client = new pg.Client({ connectionString: url, options: "-c TimeZone=UTC" });
    await client.connect();
    try {
      const all: unknown[] = [];
      for (const query of [
        "select table_name, column_name, data_type, column_default, is_nullable from information_schema.columns where table_schema = 'public' order by 1, 2",
        "select conrelid::regclass::text, conname, pg_get_constraintdef(oid) from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2",
        "select indexname, indexdef from pg_indexes where schemaname = 'public' order by 1",
        "select extname from pg_extension order by 1",
        "select * from drizzle.__drizzle_migrations order by id",
        "select * from users",
      ]) {
        all.push((await client.query(query)).rows);
      }
      return all;
    } finally {
      await client.end();
    }
  }

  async function run(url: string, query: string): Promise<void> {
    const client = new pg.Client({ connectionString: url, options: "-c TimeZone=UTC" });
    await client.connect();
    try {
      await client.query(query);
    } finally {
      await client.end();
    }
  }

  it.each([
    ["0.1.0", "0000_init", "insert into users (id, username, password_hash) values ('u1', 'alex', 'hash')"],
    [
      "0.1.1",
      "0004_overjoyed_tarantula",
      "insert into users (id, username, email, password_hash) values ('u1', 'alex', 'alex@example.com', 'hash')",
    ],
  ])("refuses a %s database with data and changes nothing", async (_version, tag, addAccount) => {
    const fresh = await createFreshDatabase();
    const older = copyMigrationsThrough(tag);
    try {
      await closeDb(await openDb(fresh.url, { migrationsFolder: older.dir }));
      await run(fresh.url, addAccount);
      const before = await contentsOf(fresh.url);
      expect(before.at(-1)).toHaveLength(1);

      const err = await caught(openDb(fresh.url));
      expect((err as Error).message).toMatch(/^this database was made by an older version and holds data/);
      expect(await contentsOf(fresh.url)).toEqual(before);

      // The older version still opens it.
      await closeDb(await openDb(fresh.url, { migrationsFolder: older.dir }));
    } finally {
      older.cleanup();
      await fresh.drop();
    }
  });

  it("installs next to tables of another program", async () => {
    const fresh = await createFreshDatabase();
    try {
      await run(fresh.url, "create table other (n int); insert into other values (1)");
      await closeDb(await openDb(fresh.url));
    } finally {
      await fresh.drop();
    }
  });

  it("applies to an empty 0.1.1 database", async () => {
    const fresh = await createFreshDatabase();
    const older = copyMigrationsThrough("0004_overjoyed_tarantula");
    try {
      await closeDb(await openDb(fresh.url, { migrationsFolder: older.dir }));
      const db = await openDb(fresh.url);
      try {
        expect(await db.select().from(schema.workspaces)).toEqual([]);
      } finally {
        await closeDb(db);
      }
    } finally {
      older.cleanup();
      await fresh.drop();
    }
  });
});

describe("acquireServerLock", () => {
  it("blocks a second holder and releases the lock", async () => {
    await withTestDb(async (url) => {
      const first = await acquireServerLock(url, { timeoutMs: 1_000 });
      try {
        const started = Date.now();
        await expect(acquireServerLock(url, { timeoutMs: 150 })).rejects.toThrow(
          "another taskboard server is already using this database",
        );
        expect(Date.now() - started).toBeGreaterThanOrEqual(100);
      } finally {
        await first.release();
      }

      const second = await acquireServerLock(url, { timeoutMs: 1_000 });
      await second.release();
      await second.release();
    });
  });

  it("takes the lock again when its connection drops", async () => {
    await withTestDb(async (url) => {
      let lost = 0;
      const lock = await acquireServerLock(url, {
        timeoutMs: 1_000,
        onLost: () => {
          lost += 1;
        },
      });
      const watch = new pg.Client({ connectionString: url, options: "-c TimeZone=UTC" });
      await watch.connect();
      try {
        const before = await watch.query<{ pid: number }>(
          "select pid from pg_stat_activity where application_name like 'taskboard-lock-%' and datname = current_database()",
        );
        const oldPid = before.rows[0]?.pid;
        expect(typeof oldPid).toBe("number");
        await watch.query("select pg_terminate_backend($1)", [oldPid]);

        const deadline = Date.now() + 3_000;
        let reacquired = false;
        while (Date.now() < deadline) {
          const result = await watch.query<{ n: number }>(
            `select count(*)::int as n
             from pg_locks l
             join pg_stat_activity a on a.pid = l.pid
             where l.locktype = 'advisory'
               and l.database = (select oid from pg_database where datname = current_database())
               and a.application_name like 'taskboard-lock-%'
               and l.pid <> $1`,
            [oldPid],
          );
          if ((result.rows[0]?.n ?? 0) > 0) {
            reacquired = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(reacquired).toBe(true);
        expect(lost).toBe(0);
        await expect(acquireServerLock(url, { timeoutMs: 150 })).rejects.toThrow(
          "another taskboard server is already using this database",
        );
      } finally {
        await watch.end().catch(() => {});
        await lock.release();
      }
    });
  });

  /** Forwards to Postgres until `silence`, after which open connections neither move nor close. */
  async function startProxy(url: string) {
    const { hostname, port } = new URL(url);
    const sockets = new Set<Socket>();
    const silent = new WeakSet<Socket>();
    let onRequest = () => {};
    const server = createServer((near) => {
      const far = connect(Number(port), hostname);
      for (const [from, to] of [
        [near, far],
        [far, near],
      ] as const) {
        sockets.add(from);
        from.on("data", (data) => {
          if (from === near) onRequest();
          if (!silent.has(from)) to.write(data);
        });
        from.on("close", () => {
          if (!silent.has(from)) to.destroy();
        });
        from.on("error", () => {});
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const target = new URL(url);
    target.hostname = "127.0.0.1";
    target.port = String((server.address() as AddressInfo).port);
    return {
      url: target.toString(),
      /** Resolves when the client next sends something, before Postgres answers it. */
      nextRequest: () =>
        new Promise<void>((resolve) => {
          onRequest = resolve;
        }),
      silence: () => {
        for (const socket of sockets) silent.add(socket);
      },
      close: () => {
        for (const socket of sockets) socket.destroy();
        server.close();
      },
    };
  }

  async function watchLock(url: string) {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    const holder = async (): Promise<number | undefined> => {
      const { rows } = await client.query<{ pid: number }>(
        `select l.pid from pg_locks l
         where l.locktype = 'advisory' and l.granted
           and l.database = (select oid from pg_database where datname = current_database())`,
      );
      return rows[0]?.pid;
    };
    return {
      client,
      holder,
      untilHeldByOtherThan: async (pid: number | undefined) => {
        await vi.waitFor(async () => {
          const now = await holder();
          expect(now).toBeDefined();
          expect(now).not.toBe(pid);
        }, 12_000);
      },
    };
  }

  it("takes the lock back from its own session when the connection goes silent", async () => {
    await withTestDb(async (url) => {
      const proxy = await startProxy(url);
      const watch = await watchLock(url);
      const onLost = vi.fn();
      const lock = await acquireServerLock(proxy.url, { onLost, checkMs: 50 });
      try {
        const before = await watch.holder();
        // Postgres sees nothing wrong with the old session, which keeps the lock.
        proxy.silence();
        await watch.untilHeldByOtherThan(before);
        expect(onLost).not.toHaveBeenCalled();
      } finally {
        await lock.release();
        expect(await watch.holder()).toBeUndefined();
        await watch.client.end();
        proxy.close();
      }
    });
  }, 20_000);

  it("releases the lock when asked to in the middle of a check", async () => {
    await withTestDb(async (url) => {
      const proxy = await startProxy(url);
      const watch = await watchLock(url);
      try {
        const lock = await acquireServerLock(proxy.url, { checkMs: 5 });
        await proxy.nextRequest();
        await lock.release();
        expect(await watch.holder()).toBeUndefined();
      } finally {
        await watch.client.end();
        proxy.close();
      }
    });
  });

  it("reconnects each time, also when the new connection drops at once", async () => {
    await withTestDb(async (url) => {
      const watch = await watchLock(url);
      const onLost = vi.fn();
      const lock = await acquireServerLock(url, { onLost });
      try {
        for (let i = 0; i < 20; i++) {
          let pid = await watch.holder();
          while (pid === undefined) pid = await watch.holder();
          await watch.client.query("select pg_terminate_backend($1)", [pid]);
          await watch.untilHeldByOtherThan(pid);
        }
        expect(onLost).not.toHaveBeenCalled();
      } finally {
        await lock.release();
        await watch.client.end();
      }
    });
  }, 20_000);

  it("gives up soon after another server took the lock", async () => {
    await withTestDb(async (url) => {
      const watch = await watchLock(url);
      const onLost = vi.fn();
      const lock = await acquireServerLock(url, { onLost });
      // The other server is already waiting when the connection drops.
      const other = acquireServerLock(url);
      let taken = false;
      while (!taken) {
        await watch.client.query("select pg_terminate_backend($1)", [await watch.holder()]);
        taken = await Promise.race([
          other.then(() => true),
          new Promise<false>((resolve) => setTimeout(() => resolve(false), 300)),
        ]);
      }
      await vi.waitFor(() => expect(onLost).toHaveBeenCalledTimes(1), 5_000);
      await lock.release();
      await (await other).release();
      await watch.client.end();
    });
  }, 20_000);

  it("keeps the long grace while the holder is unknown on a healthy connection", async () => {
    await withTestDb(async (url) => {
      const watch = await watchLock(url);
      const onLost = vi.fn();
      let clock = Date.now();
      const lock = await acquireServerLock(url, {
        onLost,
        reconnectGraceMs: 300,
        now: () => clock,
      });
      const originalQuery = pg.Client.prototype.query;
      let unknownChecks = 0;
      const spy = vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (
        this: pg.Client,
        ...args: unknown[]
      ) {
        if (typeof args[0] === "string" && args[0].includes("from pg_locks l left join pg_stat_activity")) {
          unknownChecks += 1;
          return Promise.reject(new Error("permission denied")) as never;
        }
        return (originalQuery as (...queryArgs: unknown[]) => unknown).apply(this, args) as never;
      });
      const otherPromise = acquireServerLock(url);
      let other: Awaited<ReturnType<typeof acquireServerLock>> | undefined;
      try {
        let taken = false;
        while (!taken) {
          await watch.client.query("select pg_terminate_backend($1)", [await watch.holder()]);
          taken = await Promise.race([
            otherPromise.then(() => true),
            new Promise<false>((resolve) => setTimeout(() => resolve(false), 300)),
          ]);
        }
        // Wait until the old lock has noticed the unknown holder on its healthy connection.
        await vi.waitFor(() => expect(unknownChecks).toBeGreaterThan(0), 5_000);
        const firstChecks = unknownChecks;
        expect(onLost).not.toHaveBeenCalled();
        // Time passes, but less than the grace: it must still wait, even with the clock stopped.
        clock += 100;
        await vi.waitFor(() => expect(unknownChecks).toBeGreaterThan(firstChecks), 5_000);
        expect(onLost).not.toHaveBeenCalled();
        // Once the grace has passed, it gives up without depending on how fast the machine is.
        clock += 300;
        await vi.waitFor(() => expect(onLost).toHaveBeenCalledTimes(1), 5_000);
        other = await otherPromise;
        await lock.release();
        await other.release();
      } finally {
        spy.mockRestore();
        await lock.release().catch(() => {});
        if (other) await other.release().catch(() => {});
        await watch.client.end().catch(() => {});
      }
    });
  }, 20_000);
});

describe("useTestDb", () => {
  let usedName: string | undefined;

  it("creates a fresh database", async () => {
    const testDb = await useTestDb();
    const result = await testDb.db.execute<{ name: string }>(sql`select current_database() as name`);
    usedName = result.rows[0]?.name;
    expect(usedName).toMatch(/^tb_test_/);
  });

  it("drops the database after the test finishes", async () => {
    expect(usedName).toBeDefined();
    const admin = new pg.Client({
      connectionString: testDatabaseUrl(),
      options: "-c TimeZone=UTC",
    });
    await admin.connect();
    try {
      const rows = await admin.query("select 1 from pg_database where datname = $1", [usedName]);
      expect(rows.rows).toHaveLength(0);
    } finally {
      await admin.end();
    }
  });
});

describe("createTestDb", () => {
  it("gives two parallel calls separate databases", async () => {
    const [a, b] = await Promise.all([createTestDb(), createTestDb()]);
    try {
      expect(a.url).not.toBe(b.url);
      const nameA = await a.db.execute<{ name: string }>(sql`select current_database() as name`);
      const nameB = await b.db.execute<{ name: string }>(sql`select current_database() as name`);
      expect(nameA.rows[0]?.name).toMatch(/^tb_test_/);
      expect(nameB.rows[0]?.name).toMatch(/^tb_test_/);
      expect(nameA.rows[0]?.name).not.toBe(nameB.rows[0]?.name);

      await ensureTestWorkspace(a.db);
      await a.db.insert(schema.boards).values({ workspaceId, id: "b1", name: "Work", key: "WRK" });
      expect(await a.db.select().from(schema.boards)).toHaveLength(1);
      expect(await b.db.select().from(schema.boards)).toHaveLength(0);
    } finally {
      await Promise.all([a.cleanup(), b.cleanup()]);
    }
  });
});
