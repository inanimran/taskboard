import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { closeDb, openDb } from "@taskboard/core";
import { describe, expect, it } from "vitest";
import {
  backupFileName,
  backupTimestamp,
  isBackupDue,
  preparePreMigrationBackup,
  runBackupCheck,
  selectBackupsToDelete,
} from "./backups";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const DRIZZLE_DIR = resolve(ROOT, "packages", "core", "drizzle");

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

function runMain(env: Record<string, string | undefined>) {
  const childEnv: Record<string, string | undefined> = {
    ...process.env,
    PORT: "4899",
    BACKUP_INTERVAL_HOURS: "0",
    ...env,
  };
  return spawnSync(
    process.execPath,
    [resolve(ROOT, "apps/server/node_modules/tsx/dist/cli.mjs"), resolve(ROOT, "apps/server/src/main.ts")],
    { env: childEnv, encoding: "utf8", timeout: 45_000 },
  );
}

describe("built-in backups", () => {
  it("decides when a backup is due from the newest stamp", () => {
    const now = new Date("2026-12-22T12:00:00.000Z");
    expect(isBackupDue(null, now, 24)).toBe(true);
    expect(isBackupDue(new Date(now.getTime() - 23 * 3_600_000), now, 24)).toBe(false);
    expect(isBackupDue(new Date(now.getTime() - 24 * 3_600_000), now, 24)).toBe(true);
    expect(isBackupDue(new Date(now.getTime() - 25 * 3_600_000), now, 24)).toBe(true);
    expect(isBackupDue(new Date(now.getTime() + 3_600_000), now, 24)).toBe(false);
    expect(isBackupDue(null, now, 0)).toBe(false);
    expect(isBackupDue(new Date(0), now, 0)).toBe(false);
  });

  it("formats and parses the same names as scripts/backup.sh", () => {
    expect(backupFileName(new Date("2026-12-22T01:02:03.000Z"))).toBe("taskboard-20261222-010203.db.gz");
    expect(backupTimestamp("taskboard-20261222-010203.db.gz")?.toISOString()).toBe(
      "2026-12-22T01:02:03.000Z",
    );
    expect(backupTimestamp("taskboard-20261399-256199.db.gz")).toBeNull();
  });

  it("prunes only the oldest exact-pattern backup files", () => {
    const names = [
      "taskboard-20260103-000000.db.gz",
      "taskboard-20260101-000000.db.gz",
      "taskboard-20260102-000000.db.gz",
      "taskboard-20260102-000000.db.gz.tmp-123",
      "taskboard-latest.db.gz",
      "taskboard-2026010-000000.db.gz",
      "other.db.gz",
      ".taskboard-backup-123-abcdefabcdef.db",
      ".taskboard-backup-123-abcdefabcdef.gz.tmp",
    ];
    expect(selectBackupsToDelete(names, 2, new Date("2026-12-22T12:00:00Z"))).toEqual([
      "taskboard-20260101-000000.db.gz",
    ]);
    expect(selectBackupsToDelete(names, 5, new Date("2026-12-22T12:00:00Z"))).toEqual([]);
  });

  it("backs up before a pending migration, keeps that backup through daily clean-up, and skips normal starts", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "taskboard-premig-"));
    try {
      const dataDir = join(tempDir, "data");
      mkdirSync(dataDir, { recursive: true });
      const oldFolder = join(tempDir, "old-migrations");
      const journal = JSON.parse(readFileSync(join(DRIZZLE_DIR, "meta", "_journal.json"), "utf8")) as Journal;
      const init = journal.entries[0];
      if (!init) throw new Error("missing init migration");
      writeMigrationFolder(oldFolder, [{ tag: init.tag, when: init.when }]);
      const dbPath = join(dataDir, "taskboard.db");
      const old = openDb(dbPath, { migrationsFolder: oldFolder });
      old.$client.exec("INSERT INTO boards (id, name, key) VALUES ('b1', 'Work', 'WRK')");
      closeDb(old);

      const nextFolder = join(tempDir, "next-migrations");
      writeMigrationFolder(nextFolder, [
        { tag: init.tag, when: init.when },
        {
          tag: "0001_next",
          when: init.when + 60_000,
          sql: "ALTER TABLE `boards` ADD `color` text;",
        },
      ]);

      // A normal start with no pending migrations writes nothing.
      expect(await preparePreMigrationBackup({ dataDir, dbPath, migrationsFolder: oldFolder })).toBeNull();
      expect(existsSync(join(dataDir, "backups"))).toBe(false);

      const backupPath = await preparePreMigrationBackup({
        dataDir,
        dbPath,
        migrationsFolder: nextFolder,
      });
      expect(backupPath).not.toBeNull();
      if (!backupPath) throw new Error("backup missing");
      expect(backupPath.split("/").at(-1)).toMatch(/^taskboard-pre-migration-\d{8}-\d{6}\.db\.gz$/);
      expect(existsSync(backupPath)).toBe(true);
      expect(statSync(backupPath).mode & 0o777).toBe(0o600);

      const daily = await runBackupCheck({
        dataDir,
        intervalHours: 24,
        keep: 1,
        now: () => new Date("2026-12-22T12:00:00.000Z"),
      });
      expect(daily.created).not.toBeNull();
      expect(existsSync(backupPath)).toBe(true);

      const upgraded = openDb(dbPath, { migrationsFolder: nextFolder });
      closeDb(upgraded);
      expect(await preparePreMigrationBackup({ dataDir, dbPath, migrationsFolder: nextFolder })).toBeNull();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("writes at most one pre-migration backup for the same database state", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "taskboard-premig-reuse-"));
    try {
      const dataDir = join(tempDir, "data");
      mkdirSync(dataDir, { recursive: true });
      const journal = JSON.parse(readFileSync(join(DRIZZLE_DIR, "meta", "_journal.json"), "utf8")) as Journal;
      const init = journal.entries[0];
      if (!init) throw new Error("missing init migration");
      const oldFolder = join(tempDir, "old-migrations");
      writeMigrationFolder(oldFolder, [{ tag: init.tag, when: init.when }]);
      const dbPath = join(dataDir, "taskboard.db");
      const old = openDb(dbPath, { migrationsFolder: oldFolder });
      old.$client.exec("INSERT INTO boards (id, name, key) VALUES ('b1', 'Work', 'WRK')");
      closeDb(old);

      const nextFolder = join(tempDir, "next-migrations");
      writeMigrationFolder(nextFolder, [
        { tag: init.tag, when: init.when },
        {
          tag: "0001_next",
          when: init.when + 60_000,
          sql: "ALTER TABLE `boards` ADD `color` text;",
        },
      ]);
      const first = await preparePreMigrationBackup({ dataDir, dbPath, migrationsFolder: nextFolder });
      const second = await preparePreMigrationBackup({
        dataDir,
        dbPath,
        migrationsFolder: nextFolder,
        now: () => new Date(Date.now() + 60_000),
      });
      expect(first).not.toBeNull();
      expect(second).toBe(first);
      const pre = readdirSync(join(dataDir, "backups")).filter(
        (name) => name.startsWith("taskboard-pre-migration-") && !name.endsWith(".state"),
      );
      expect(pre).toHaveLength(1);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("names the pre-migration backup and restore command when a migration fails, leaving the old file intact", {
    timeout: 50_000,
  }, () => {
    const tempDir = mkdtempSync(join(tmpdir(), "taskboard-premig-fail-"));
    try {
      const dataDir = join(tempDir, "data");
      mkdirSync(dataDir, { recursive: true });
      const journal = JSON.parse(readFileSync(join(DRIZZLE_DIR, "meta", "_journal.json"), "utf8")) as Journal;
      const init = journal.entries[0];
      if (!init) throw new Error("missing init migration");
      const oldFolder = join(tempDir, "old-migrations");
      writeMigrationFolder(oldFolder, [{ tag: init.tag, when: init.when }]);
      const dbPath = join(dataDir, "taskboard.db");
      const old = openDb(dbPath, { migrationsFolder: oldFolder });
      old.$client.exec("INSERT INTO boards (id, name, key) VALUES ('b1', 'Work', 'WRK')");
      closeDb(old);

      const badFolder = join(tempDir, "bad-migrations");
      writeMigrationFolder(badFolder, [
        { tag: init.tag, when: init.when },
        {
          tag: "0001_bad",
          when: init.when + 60_000,
          sql:
            "ALTER TABLE `boards` ADD `color` text;\n" +
            "CREATE TABLE broken (id integer REFERENCES boards(id));\n" +
            "INSERT INTO broken (id) VALUES (999);",
        },
      ]);
      const backupsDir = join(dataDir, "backups");
      mkdirSync(backupsDir, { recursive: true });
      writeFileSync(join(backupsDir, "taskboard-pre-migration-20200101-000000.db.gz"), "older");
      const result = runMain({
        DATA_DIR: dataDir,
        MIGRATIONS_DIR: badFolder,
        TASKBOARD_USERNAME: "alex",
        TASKBOARD_PASSWORD: "password",
      });
      expect(result.status).toBe(1);
      const output = `${result.stdout}\n${result.stderr}`;
      const names = readdirSync(backupsDir);
      const preNames = names.filter(
        (name) => name.startsWith("taskboard-pre-migration-") && !name.endsWith(".state"),
      );
      expect(preNames).toHaveLength(1);
      const pre = preNames[0];
      expect(pre).toBeTruthy();
      expect(pre).not.toBe("taskboard-pre-migration-20200101-000000.db.gz");
      if (!pre) throw new Error("pre-migration backup missing");
      const backupPath = join(dataDir, "backups", pre);
      expect(output).toContain(backupPath);
      expect(output).toContain(`restore with: scripts/restore.sh ${backupPath}`);

      const reopened = openDb(dbPath, { migrationsFolder: oldFolder });
      expect(reopened.$client.prepare("SELECT name FROM boards WHERE id = 'b1'").get()).toEqual({
        name: "Work",
      });
      const columns = reopened.$client.prepare("PRAGMA table_info(boards)").all() as { name: string }[];
      expect(columns.map((column) => column.name)).not.toContain("color");
      expect(
        reopened.$client.prepare("SELECT name FROM sqlite_master WHERE name = 'broken'").get(),
      ).toBeUndefined();
      closeDb(reopened);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("does not make a pre-migration backup with half an env pair or a new database", {
    timeout: 30_000,
  }, () => {
    const tempDir = mkdtempSync(join(tmpdir(), "taskboard-normal-start-"));
    try {
      const dataDir = join(tempDir, "existing");
      mkdirSync(dataDir, { recursive: true });
      const db = openDb(join(dataDir, "taskboard.db"));
      closeDb(db);
      const env: NodeJS.ProcessEnv = { ...process.env, TASKBOARD_USERNAME: "alex" };
      delete env.TASKBOARD_PASSWORD;
      delete env.MIGRATIONS_DIR;
      const existing = runMain({ ...env, DATA_DIR: dataDir });
      expect(existing.status).toBe(1);
      expect(`${existing.stdout}\n${existing.stderr}`).toContain(
        "Set both TASKBOARD_USERNAME and TASKBOARD_PASSWORD",
      );
      expect(readdirSync(join(dataDir, "backups")).filter((name) => name.startsWith("taskboard-"))).toEqual(
        [],
      );

      const newDir = join(tempDir, "fresh");
      const fresh = runMain({ ...env, DATA_DIR: newDir });
      expect(fresh.status).toBe(1);
      expect(`${fresh.stdout}\n${fresh.stderr}`).toContain(
        "Set both TASKBOARD_USERNAME and TASKBOARD_PASSWORD",
      );
      expect(readdirSync(join(newDir, "backups")).filter((name) => name.startsWith("taskboard-"))).toEqual(
        [],
      );
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("ignores future-dated backups when deciding, pruning and writing real backups", async () => {
    const now = new Date("2026-12-22T12:00:00.000Z");
    const future = "taskboard-20990101-000000.db.gz";
    const real = "taskboard-20261222-120000.db.gz";
    expect(selectBackupsToDelete([future, real], 1, now)).toEqual([]);
    expect(selectBackupsToDelete([future, "taskboard-20260101-000000.db.gz", real], 1, now)).toEqual([
      "taskboard-20260101-000000.db.gz",
    ]);

    const dataDir = mkdtempSync(join(tmpdir(), "taskboard-backups-"));
    try {
      const backupsDir = join(dataDir, "backups");
      mkdirSync(backupsDir, { recursive: true });
      const db = openDb(join(dataDir, "taskboard.db"));
      closeDb(db);
      writeFileSync(join(backupsDir, future), "future");

      const outcome = await runBackupCheck({
        dataDir,
        intervalHours: 24,
        keep: 1,
        now: () => now,
      });
      expect(outcome.created).not.toBeNull();
      expect(existsSync(join(backupsDir, future))).toBe(true);
      expect(existsSync(join(backupsDir, outcome.created ?? ""))).toBe(true);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
