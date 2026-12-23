import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { checkDbFile, closeDb, openDb } from "./db";
import * as schema from "./schema";

const DRIZZLE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "drizzle");

type Journal = {
  entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
};

function writeMigrationFolder(folder: string, entries: { tag: string; when: number; sql?: string }[]): void {
  mkdirSync(join(folder, "meta"), { recursive: true });
  for (const entry of entries) {
    const sql = entry.sql ?? readFileSync(join(DRIZZLE_DIR, `${entry.tag}.sql`), "utf8");
    writeFileSync(join(folder, `${entry.tag}.sql`), sql);
  }
  const journal: Journal = {
    entries: entries.map((entry, idx) => ({
      idx,
      version: "6",
      when: entry.when,
      tag: entry.tag,
      breakpoints: true,
    })),
  };
  writeFileSync(
    join(folder, "meta", "_journal.json"),
    JSON.stringify({ version: "7", dialect: "sqlite", entries: journal.entries }),
  );
}

describe("openDb", () => {
  it("migrates an in-memory database and enforces foreign keys", () => {
    const db = openDb(":memory:");

    expect(db.select().from(schema.boards).all()).toEqual([]);
    db.insert(schema.boards).values({ id: "b1", name: "Work", key: "WRK" }).run();
    const board = db.select().from(schema.boards).where(eq(schema.boards.id, "b1")).get();
    expect(board).toMatchObject({ id: "b1", key: "WRK", nextTaskNumber: 1, archivedAt: null });

    expect(() =>
      db.insert(schema.boardStages).values({ id: "s-bad", boardId: "missing", name: "Backlog" }).run(),
    ).toThrow(/FOREIGN KEY/i);
    db.insert(schema.boardStages).values({ id: "s1", boardId: "b1", name: "Backlog" }).run();
    expect(db.select().from(schema.boardStages).all()).toHaveLength(1);
  });

  it("sets synchronous=FULL on a file database so committed writes survive power loss", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "taskboard-sync-"));
    try {
      const db = openDb(join(tempDir, "full.db"));
      db.insert(schema.boards).values({ id: "b1", name: "Work", key: "WRK" }).run();
      expect(db.$client.pragma("synchronous", { simple: true })).toBe(2);
      closeDb(db);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("reopens a file database without losing rows or re-running migrations", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "taskboard-reopen-"));
    try {
      const dbPath = join(tempDir, "reopen.db");
      const first = openDb(dbPath);
      first.insert(schema.boards).values({ id: "b1", name: "Work", key: "WRK" }).run();
      first.insert(schema.tasks).values({ id: "t1", boardId: "b1", number: 1, title: "Parent" }).run();
      const migrationsAfterFirst = first.$client
        .prepare("select count(*) as n from __drizzle_migrations")
        .get() as { n: number };
      closeDb(first);

      const second = openDb(dbPath);
      expect(second.select().from(schema.boards).all()).toHaveLength(1);
      expect(
        second
          .select()
          .from(schema.tasks)
          .all()
          .map((task) => task.id),
      ).toEqual(["t1"]);
      const migrationsAfterSecond = second.$client
        .prepare("select count(*) as n from __drizzle_migrations")
        .get() as { n: number };
      expect(migrationsAfterSecond.n).toBe(migrationsAfterFirst.n);
      closeDb(second);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("opens a database from migration 0006 with its leftover columns and still writes and reads rows", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "taskboard-leftover-"));
    try {
      const dbPath = join(tempDir, "old.db");
      const first = openDb(dbPath);
      // The squashed schema dropped these two columns, but databases that ran 0006 still have them.
      first.$client.exec(`
        ALTER TABLE users ADD COLUMN display_name text;
        ALTER TABLE task_comments ADD COLUMN author_id text;
        INSERT INTO users (id, username, password_hash, display_name) VALUES ('u1', 'alex', 'hash', 'Alex');
        INSERT INTO boards (id, name, key) VALUES ('b1', 'Work', 'WRK');
        INSERT INTO tasks (id, board_id, number, title) VALUES ('t1', 'b1', 1, 'Parent');
        INSERT INTO task_comments (id, task_id, body, author_id, author_label)
          VALUES ('c1', 't1', 'Keep me', 'u1', 'alex');
      `);
      closeDb(first);

      const db = openDb(dbPath);
      db.insert(schema.users).values({ id: "u2", username: "second", passwordHash: "hash" }).run();
      db.insert(schema.taskComments)
        .values({ id: "c2", taskId: "t1", body: "New comment", authorLabel: "alex" })
        .run();
      expect(
        db
          .select()
          .from(schema.users)
          .all()
          .map((user) => user.username)
          .sort(),
      ).toEqual(["alex", "second"]);
      expect(
        db
          .select()
          .from(schema.taskComments)
          .all()
          .map((comment) => comment.body),
      ).toEqual(["Keep me", "New comment"]);
      closeDb(db);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("applies the next migration on top of the squashed one without losing rows", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "taskboard-upgrade-"));
    try {
      const journal = JSON.parse(readFileSync(join(DRIZZLE_DIR, "meta", "_journal.json"), "utf8")) as Journal;
      const init = journal.entries[0];
      if (!init) throw new Error("missing init migration");
      const folder = join(tempDir, "drizzle");
      writeMigrationFolder(folder, [{ tag: init.tag, when: init.when }]);

      const dbPath = join(tempDir, "upgrade.db");
      const before = openDb(dbPath, { migrationsFolder: folder });
      before.insert(schema.boards).values({ id: "b1", name: "Work", key: "WRK" }).run();
      before.insert(schema.tasks).values({ id: "t1", boardId: "b1", number: 1, title: "Keep" }).run();
      closeDb(before);

      const nextWhen = init.when + 60_000;
      writeMigrationFolder(folder, [
        { tag: init.tag, when: init.when },
        { tag: "next", when: nextWhen, sql: "ALTER TABLE `boards` ADD `color` text;" },
      ]);

      const after = openDb(dbPath, { migrationsFolder: folder });
      expect(after.select().from(schema.boards).where(eq(schema.boards.id, "b1")).get()?.name).toBe("Work");
      expect(after.select().from(schema.tasks).where(eq(schema.tasks.id, "t1")).get()?.title).toBe("Keep");
      const columns = after.$client.prepare("PRAGMA table_info(boards)").all() as { name: string }[];
      expect(columns.map((column) => column.name)).toContain("color");
      closeDb(after);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("checkDbFile", () => {
  it("notices a damaged database file and passes a healthy one", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "taskboard-damaged-"));
    try {
      const dbPath = join(tempDir, "taskboard.db");
      closeDb(openDb(dbPath));
      expect(checkDbFile(dbPath)).toEqual({ ok: true, messages: [] });

      // The file still opens with its last page overwritten; only the full check finds it.
      const bytes = readFileSync(dbPath);
      bytes.fill(0xff, bytes.length - 4096);
      writeFileSync(dbPath, bytes);
      const damaged = checkDbFile(dbPath);
      expect(damaged.ok).toBe(false);
      // The server starts anyway on "io_error", which means the check itself could not run.
      expect(damaged.kind).not.toBe("io_error");
      expect(damaged.messages).not.toEqual([]);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
